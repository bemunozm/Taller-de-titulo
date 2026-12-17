import { Module } from '@nestjs/common';
import { DirectCallRegistry } from './direct-call.registry';

/**
 * Only the in-memory registry of direct calls, with no dependencies: both
 * `DigitalConciergeModule` (owns the calls) and `MediamtxModule` (its auth hook
 * accepts only live calls) import it, so neither depends on the other.
 */
@Module({
  providers: [DirectCallRegistry],
  exports: [DirectCallRegistry],
})
export class DirectCallStateModule {}
