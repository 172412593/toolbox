import type { PetModelDescriptor, PetModelKind } from './types'

export type PetModelDriverLoader<
  TDriver,
  TContext,
  TKind extends PetModelKind = PetModelKind
> = (
  descriptor: Extract<PetModelDescriptor, { kind: TKind }>,
  context: TContext
) => Promise<TDriver>

/**
 * Factory / Strategy Registry for desktop pet 3D model drivers.
 * Decouples the scene host (`ManboEngine`) from concrete model loaders (FBX, GLB, future VRM).
 */
export class PetModelDriverRegistry<TDriver, TContext> {
  private readonly loaders = new Map<
    PetModelKind,
    (descriptor: PetModelDescriptor, context: TContext) => Promise<TDriver>
  >()

  public register<TKind extends PetModelKind>(
    kind: TKind,
    loader: PetModelDriverLoader<TDriver, TContext, TKind>
  ): this {
    this.loaders.set(kind, (desc, ctx) =>
      loader(desc as Extract<PetModelDescriptor, { kind: TKind }>, ctx)
    )
    return this
  }

  public has(kind: PetModelKind): boolean {
    return this.loaders.has(kind)
  }

  public async create(descriptor: PetModelDescriptor, context: TContext): Promise<TDriver> {
    const loader = this.loaders.get(descriptor.kind)
    if (!loader) {
      throw new Error(`未注册模型驱动策略: ${descriptor.kind}`)
    }
    return loader(descriptor, context)
  }
}
