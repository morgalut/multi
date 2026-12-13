export class Client { constructor(private provider: { embed(r: unknown): Promise<number[]> }) {} vector(r: unknown) { return this.provider.embed(r); } }
