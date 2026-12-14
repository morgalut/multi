import { describe, it, expect } from 'vitest';
import { LocalModelName, ModelAssetRequest } from '../src/model-assets.js';
describe('v11 model settings contracts', () => {
    it.each(['qwen2.5-coder:3b', 'llama3.2:latest', 'someone/model-v2:Q4_K_M'])('accepts local model %s', name => expect(LocalModelName.safeParse(name).success).toBe(true));
    it.each(['https://example/model', '../model', 'model:cloud', 'model-cloud', 'registry.example/library/model', 'model\n--flag'])('refuses nonlocal/unsafe model %s', name => expect(LocalModelName.safeParse(name).success).toBe(false));
    it('does not allow authority flags or source bytes in a prepare request', () => { expect(ModelAssetRequest.safeParse({ sessionId: '00000000-0000-4000-8000-000000000001', connectionId: '00000000-0000-4000-8000-000000000002', operation: 'pull', model: 'example', approve: true }).success).toBe(false); });
});
