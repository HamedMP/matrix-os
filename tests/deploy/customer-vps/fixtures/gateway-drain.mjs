// Process fixture for gateway-restart-survival.sh. Only the provider is local.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDispatcher } from '../../../../packages/gateway/src/dispatcher.ts';
import { createExecutionAdmissionFence } from '../../../../packages/gateway/src/execution-admission-fence.ts';
import { createManagedFeatureRestartCoordinator } from '../../../../packages/gateway/src/managed-feature-restart.ts';
import { registerGatewayShutdown } from '../../../../packages/gateway/src/process-shutdown.ts';

const dir = process.argv[2];
const fence = createExecutionAdmissionFence();
const dispatcher = createDispatcher({
  homePath: dir, executionAdmissionFence: fence,
  async *spawnFn() {
    // The test releases a real child only after systemd begins the restart.
    const child = spawn('/bin/sh', ['-c', `
      echo $$ > "$1/started"
      for i in $(seq 1 200); do
        if test -f "$1/finish"; then echo $$ > "$1/finished"; exit 0; fi
        sleep 0.1
      done
      exit 1
    `, 'turn', dir], { stdio: 'ignore' });
    const [code] = await once(child, 'exit');
    if (code !== 0) throw new Error('Turn interrupted');
    yield { type: 'result', data: { sessionId: 'fixture', cost: 0, turns: 1 } };
  },
});
const drain = createManagedFeatureRestartCoordinator({
  fence, isIdle: () => !dispatcher.activeCount && !dispatcher.queueLength,
});
registerGatewayShutdown({
  process, disposeProcessErrors() {}, shutdownTelemetry: async () => {},
  closeGateway: async () => {
    const waiting = drain.drain();
    await writeFile(join(dir, 'draining'), String(process.pid));
    await waiting;
    await drain.close();
  },
});
setInterval(() => {}, 1000);
try {
  await readFile(join(dir, 'finished'));
  await writeFile(join(dir, 'replacement'), String(process.pid));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  await dispatcher.dispatch('fixture', undefined, () => {});
}
