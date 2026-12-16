/**
 * API keys for model connections (DESIGN §4/§5, ADR 0012 §2). Pure: no vscode import; VS Code's
 * SecretStorage is injected as a SecretStore.
 *
 * - The runtime database stores only `credentialRef` (`agentStudio.credential.<connection uuid>`).
 * - The secret lives in SecretStorage under that key and is handed to the worker with
 *   `models.credentials.provide` over the private fd-3 channel, after every worker (re)start and after a
 *   connection is added. The worker keeps it in memory only.
 * - A key is read only for the connection whose id the ref names. A connection whose ref names another
 *   id is refused, so a tampered or mistaken record cannot send one provider's key to another's hosts.
 * - The secret is never logged, echoed, rendered or put in an error: callers receive ids and error codes.
 *   Every key the vault sees is registered with the Redactor guarding the output channel.
 */
import type { ErrorCode, ModelConnection } from "@agent-studio/contracts";
import type { Redactor } from "./redaction.js";
import { RpcRequestError, type RuntimeRequester } from "./rpc-client.js";

/** The subset of vscode.SecretStorage used here. */
export interface SecretStore {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export const CREDENTIAL_PREFIX = "agentStudio.credential.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_SECRET_LENGTH = 8192;

export function credentialRefFor(connectionId: string): string {
  if (!UUID.test(connectionId)) throw new Error("connection id must be a lowercase UUID");
  return `${CREDENTIAL_PREFIX}${connectionId}`;
}

/** True only when the ref is exactly the one this connection's id produces. */
export function refBelongsTo(connection: Pick<ModelConnection, "id" | "credentialRef">): boolean {
  return connection.credentialRef !== null && UUID.test(connection.id) && connection.credentialRef === `${CREDENTIAL_PREFIX}${connection.id}`;
}

/** Validation for a pasted key: non-empty, bounded, single line, no surrounding whitespace. Returns an error or undefined. */
export function validateSecret(value: string): string | undefined {
  if (value.length === 0) return "Enter the API key.";
  if (value.length > MAX_SECRET_LENGTH) return `The key is longer than ${MAX_SECRET_LENGTH} characters.`;
  if (value.trim() !== value) return "Remove leading or trailing spaces.";
  if (/[\r\n\0]/.test(value)) return "The key must be a single line.";
  if (!/^[\x21-\x7e]+$/.test(value)) return "The key contains a space or a character that keys never use. Copy it again.";
  return undefined;
}

export type ProvideOutcome =
  | { readonly connectionId: string; readonly status: "provided" }
  | { readonly connectionId: string; readonly status: "no_credential" }
  | { readonly connectionId: string; readonly status: "missing_secret" }
  | { readonly connectionId: string; readonly status: "ref_mismatch" }
  | { readonly connectionId: string; readonly status: "failed"; readonly code: ErrorCode };

export type VaultLog = (level: "debug" | "info" | "warn" | "error", message: string) => void;

export class CredentialVault {
  constructor(
    private readonly store: SecretStore,
    private readonly redactor: Redactor,
    private readonly log: VaultLog = () => {},
  ) {}

  /** Stores the key under the connection's ref. */
  async save(connectionId: string, secret: string): Promise<string> {
    const problem = validateSecret(secret);
    if (problem) throw new Error(problem);
    const ref = credentialRefFor(connectionId);
    this.redactor.add(secret);
    await this.store.store(ref, secret);
    return ref;
  }

  async has(connection: Pick<ModelConnection, "id" | "credentialRef">): Promise<boolean> {
    return (await this.read(connection)) !== undefined;
  }

  /** Deletes the connection's key (if any). Never throws for a missing key. */
  async remove(connectionId: string): Promise<void> {
    const ref = credentialRefFor(connectionId);
    const old = await this.store.get(ref);
    await this.store.delete(ref);
    if (old !== undefined) this.redactor.forget(old);
    this.log("info", `credential removed for connection ${connectionId}`);
  }

  /**
   * Sends the stored key of one connection to the worker. The result carries only the id and a status or
   * error code; the secret never leaves this method except inside the typed request.
   */
  async provide(rpc: RuntimeRequester, connection: Pick<ModelConnection, "id" | "credentialRef">): Promise<ProvideOutcome> {
    const connectionId = connection.id;
    if (connection.credentialRef === null) return { connectionId, status: "no_credential" };
    if (!refBelongsTo(connection)) {
      this.log("warn", `credential reference of connection ${connectionId} does not match its id; the key is not sent`);
      return { connectionId, status: "ref_mismatch" };
    }
    const secret = await this.read(connection);
    if (secret === undefined) {
      this.log("warn", `no stored API key for connection ${connectionId}; requests will fail with CREDENTIAL_MISSING until one is added`);
      return { connectionId, status: "missing_secret" };
    }
    try {
      await rpc.request("models.credentials.provide", { connectionId, secret });
      this.log("info", `credential provided to the runtime for connection ${connectionId}`);
      return { connectionId, status: "provided" };
    } catch (e) {
      const code: ErrorCode = e instanceof RpcRequestError ? e.code : "INTERNAL";
      // Only the code: a message could, in a faulty peer, quote the request.
      this.log("warn", `credential provide failed for connection ${connectionId}: ${code}`);
      return { connectionId, status: "failed", code };
    }
  }

  /** Provides every connection's stored key (called after each worker start). */
  async provideAll(rpc: RuntimeRequester, connections: readonly Pick<ModelConnection, "id" | "credentialRef">[]): Promise<ProvideOutcome[]> {
    const out: ProvideOutcome[] = [];
    for (const c of connections) out.push(await this.provide(rpc, c));
    return out;
  }

  private async read(connection: Pick<ModelConnection, "id" | "credentialRef">): Promise<string | undefined> {
    if (!refBelongsTo(connection) || connection.credentialRef === null) return undefined;
    const secret = await this.store.get(connection.credentialRef);
    if (secret === undefined || validateSecret(secret) !== undefined) return undefined;
    this.redactor.add(secret);
    return secret;
  }
}
