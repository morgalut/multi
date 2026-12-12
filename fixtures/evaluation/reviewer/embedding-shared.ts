export class Client { constructor(private cache: { get(r: unknown): Promise<number[]> }) {} vector(r: unknown) { return this.cache.get(r); } }
