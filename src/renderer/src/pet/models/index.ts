import { GlbModelDriver } from './glbModelDriver'
import { ManboModelDriver } from './manboModelDriver'
import { PetModelDriverRegistry } from './modelDriverFactory'
import type { PetDriverInitOptions, PetModelDriver } from './types'

export type {
  BuiltinManboDescriptor,
  CustomGlbDescriptor,
  PetDriverFrameOutput,
  PetDriverInitOptions,
  PetDriverUpdateContext,
  PetModelDescriptor,
  PetModelDriver,
  PetModelKind
} from './types'
export { PetModelDriverRegistry } from './modelDriverFactory'

/**
 * Creates the default desktop pet model driver factory pre-registered with:
 * - `builtin-manbo`: Built-in Uma Musume FBX driver
 * - `custom-glb`: User-uploaded glTF 2.0 binary (.glb) driver
 */
export function createPetModelDriverRegistry(): PetModelDriverRegistry<
  PetModelDriver,
  PetDriverInitOptions
> {
  return new PetModelDriverRegistry<PetModelDriver, PetDriverInitOptions>()
    .register('builtin-manbo', (desc, opts) => ManboModelDriver.load(desc, opts))
    .register('custom-glb', (desc, opts) => GlbModelDriver.load(desc, opts))
}
