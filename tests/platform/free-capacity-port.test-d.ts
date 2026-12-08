import { expectTypeOf, it } from 'vitest';
import type { FreeCapacityPort } from '../../packages/platform/src/free-tier/provision-free-runtime.js';

it('requires a read-only peek on every connected Free capacity port', () => {
  expectTypeOf<FreeCapacityPort>().toEqualTypeOf<Required<FreeCapacityPort>>();
});
