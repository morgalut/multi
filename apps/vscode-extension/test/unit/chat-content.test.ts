import { describe, expect, it } from "vitest";
import { splitChatContent } from "../../src/webview/client/chat-content.js";

describe("inert chat content blocks", () => {
  it("separates fenced code with language and preserves exact copy text", () => {
    expect(splitChatContent("Example:\n```js\nconsole.log('Hello');\n```\nDone.")).toEqual([
      { kind: "text", text: "Example:\n" },
      { kind: "code", language: "js", text: "console.log('Hello');\n" },
      { kind: "text", text: "Done." },
    ]);
  });
  it("shows unfinished streaming code without dropping its last character", () => {
    expect(splitChatContent("```python\nprint('hello')")).toEqual([{kind:"code",language:"python",text:"print('hello')"}]);
  });
  it("never interprets HTML or turns URLs into active content", () => {
    const text = '<script>alert(1)</script> [click](javascript:alert(1))';
    expect(splitChatContent(text)).toEqual([{kind:"text",text}]);
  });
  it("accepts longer closing fences and retains embedded shorter fences", () => {
    expect(splitChatContent("````text\n```\n````")).toEqual([{kind:"code",language:"text",text:"```\n"}]);
  });
});
