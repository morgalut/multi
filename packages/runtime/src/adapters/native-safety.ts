/** Trusted process adapter. Model providers never receive this object or its private pipe. */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import type { Duplex } from "node:stream";
import { FrameDecoder, encodeFrame, HelloReject, Response, SafetyHelloAck, PROTOCOL_NAME, type Session, type SafetyIdentity, type NativeSafetyConfig } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";


function verifyBinary(path: string, expected: string): void {
  if (!path.startsWith("/") || !statSync(path).isFile() || (statSync(path).mode & 0o022) !== 0) {
    throw new DomainError("UNSUPPORTED_ISOLATION", "native artifact is unavailable or has unsafe permissions");
  }
  if (createHash("sha256").update(readFileSync(path)).digest("hex") !== expected) {
    throw new DomainError("VERSION_MISMATCH", "native artifact integrity mismatch; rebuild the extension");
  }
}

export class NativeSafetyConnection {
  get isClosed(): boolean { return this.closed; }
  private id = 1;
  private readonly pending = new Map<number, { method: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private closed = false;
  private pipe!: Duplex;
  private child!: ChildProcess;
  private ackResolve: ((identity: SafetyIdentity) => void) | undefined;
  private ackReject: ((e: Error) => void) | undefined;
  private established = false;

  static async open(config: NativeSafetyConfig, session: Session): Promise<NativeSafetyConnection> {
    if (process.platform !== "linux" || process.arch !== "x64") throw new DomainError("UNSUPPORTED_ISOLATION", "strict execution requires verified Linux x64");
    verifyBinary(config.corePath, config.coreDigest);
    verifyBinary(config.shimPath, config.shimDigest);
    const self = new NativeSafetyConnection();
    self.child = spawn(config.corePath, [
      "--safety", "--workspace", config.workspaceRoot, "--scratch-parent", config.scratchParent,
      "--shim", config.shimPath, "--shim-digest", config.shimDigest,
      "--workspace-id", session.workspaceId, "--session-id", session.id,
      "--mode", session.mode, "--policy", session.policy, "--policy-version", String(session.policyVersion),
      "--trusted",
    ], { env: {}, shell: false, stdio: ["ignore", "ignore", "pipe", "pipe"] });
    self.child.on("error", () => self.close(new DomainError("UNSUPPORTED_ISOLATION", "native broker could not start")));
    self.pipe = self.child.stdio[3] as Duplex;
    if (!self.pipe || typeof self.pipe.write !== "function") {
      self.close(new DomainError("UNSUPPORTED_ISOLATION", "native broker private transport is unavailable"));
      throw new DomainError("UNSUPPORTED_ISOLATION", "native broker private transport is unavailable");
    }
    self.child.stderr?.on("data", () => {}); // diagnostic payloads never become authorization or session content
    const decoder = new FrameDecoder();
    self.pipe.on("data", (chunk: Buffer) => {
      try {
        for (const raw of decoder.push(chunk)) self.receive(raw, config.coreDigest);
      } catch {
        self.close(new DomainError("PROTOCOL_ERROR", "invalid native protocol frame"));
      }
    });
    self.pipe.on("error", () => self.close(new DomainError("UNKNOWN_OUTCOME", "native transport failed; do not retry an uncertain command")));
    self.pipe.on("end", () => self.close(new DomainError("UNKNOWN_OUTCOME", "native broker closed; reconcile scratch and evidence before another command")));
    self.child.on("exit", () => self.close(new DomainError("UNKNOWN_OUTCOME", "native broker exited; no command was automatically retried")));
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { self.close(); reject(new DomainError("VERSION_MISMATCH", "native handshake timeout")); }, 5000);
        self.ackResolve = () => { clearTimeout(timer); resolve(); };
        self.ackReject = (e) => { clearTimeout(timer); reject(e); };
        self.pipe.write(encodeFrame({ type: "hello", protocol: PROTOCOL_NAME, versions: [2], peer: { name: "agent-studio-runtime", build: "0.2.0" } }));
      });
      return self;
    } catch (e) {
      self.close();
      throw e;
    }
  }

  request(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    if (this.closed) return Promise.reject(new DomainError("UNKNOWN_OUTCOME", "native connection closed; command not retried"));
    const id = this.id;
    const frame = encodeFrame({ type: "request", id, method, params });
    this.id++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new DomainError("UNKNOWN_OUTCOME", "native response timed out; reconcile before any new command"));
        this.close();
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try { this.pipe.write(frame); } catch { this.close(); }
    });
  }

  close(error = new DomainError("UNKNOWN_OUTCOME", "native broker stopped; pending operations not retried")): void {
    if (this.closed) return;
    this.closed = true;
    this.ackReject?.(error);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      const uncertain = p.method === "broker.decide" || p.method === "process.start"
        || p.method.startsWith("patch.")
        || p.method.startsWith("harness.")
        || (p.method.startsWith("mcp.") && p.method !== "mcp.assess");
      p.reject(uncertain && error instanceof DomainError && error.code !== "UNKNOWN_OUTCOME"
        ? new DomainError("UNKNOWN_OUTCOME", "native response was lost or invalid; reconcile broker state before retrying")
        : error);
    }
    this.pending.clear();
    // EOF requests orderly tree cancellation. Kill the broker only if it fails to exit; bwrap also has die-with-parent.
    this.pipe?.end();
    const child = this.child;
    const timer = setTimeout(() => { if (child?.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, 2000);
    timer.unref();
  }

  private receive(raw: unknown, digest: string): void {
    if (!this.established) {
      const ack = SafetyHelloAck.safeParse(raw);
      if (!ack.success || ack.data.identity.sha256 !== digest || ack.data.identity.target !== "x86_64-unknown-linux-gnu") {
        const rejection = HelloReject.safeParse(raw);
        this.close(new DomainError("VERSION_MISMATCH", rejection.success ? rejection.data.reason : "native identity or protocol mismatch"));
        return;
      }
      this.established = true;
      this.ackResolve?.(ack.data.identity);
      return;
    }
    const parsed = Response.safeParse(raw);
    if (!parsed.success) return this.close(new DomainError("PROTOCOL_ERROR", "invalid native response"));
    const response = parsed.data;
    const pending = this.pending.get(response.id);
    if (!pending) return this.close(new DomainError("PROTOCOL_ERROR", "unsolicited native response"));
    this.pending.delete(response.id);
    clearTimeout(pending.timer);
    if ("error" in response) pending.reject(new DomainError(response.error.code, response.error.message));
    else pending.resolve(response.result);
  }
}
