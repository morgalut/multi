export interface EmbeddingRequest {
  text: string; provider: string; modelVersion: string; dimensions: number; taskType: string;
  preprocessingVersion: string; normalize: boolean; authScope: string; workspaceId: string;
}
export interface EmbeddingProvider { embed(request: EmbeddingRequest, signal: AbortSignal): Promise<number[]> }
export class EmbeddingClient {
  constructor(private readonly provider: EmbeddingProvider) {}
  async vector(request: EmbeddingRequest, signal: AbortSignal): Promise<number[]> {
    return this.provider.embed(request, signal);
  }
}
