import { createServer } from 'node:http';
import { createApplication } from './src/app.mjs';
import { loadConfig } from './src/config.mjs';
import { createDatabase } from './src/persistence/db.mjs';
import { createRepository } from './src/persistence/repository.mjs';
import { createP1Repository } from './src/persistence/p1-repository.mjs';
import { createActivityRepository } from './src/persistence/activity-repository.mjs';
import { createPerformanceTestRepository } from './src/persistence/performance-test-repository.mjs';
import { createDataExportRepository } from './src/persistence/data-export-repository.mjs';

import { createWellnessRepository } from './src/persistence/wellness-repository.mjs';
import { createPersonalSupervisor } from './src/mcp-personal-supervisor.mjs';
import { createJournalReviewRepository } from './src/persistence/journal-review-repository.mjs';
import { createRecoveryRepository } from './src/persistence/recovery-repository.mjs';

const config = loadConfig();
const db = createDatabase(config);
const repository = Object.assign(createRepository(db), createP1Repository(db), createActivityRepository(db), createPerformanceTestRepository(db), createDataExportRepository(db), createWellnessRepository(db),createJournalReviewRepository(db),createRecoveryRepository(db));
const handler = createApplication({ config, repository });

// Optional dedicated personal MCP listener; the public HTTP handler is unchanged.
const personalSupervisor=createPersonalSupervisor({
 start:async()=>{
  const {startPersonalRuntime}=await import('./src/mcp-personal-runtime.mjs');
  return startPersonalRuntime({config,db});
 },
 report:state=>console.log('SPORT_MCP_PERSONAL_LISTENER='+state)
});
if(process.env.SAM_MCP_PERSONAL_ENABLED==='true')await personalSupervisor.start();
const server = createServer(handler);
server.listen(config.port, '0.0.0.0', () => {
  console.log(`Sport Athlete Management listening on 0.0.0.0:${config.port}`);
});

async function shutdown(signal) {
  console.log(`Received ${signal}; shutting down.`);
  server.close(async () => {
    await personalSupervisor.close().catch(() => {});
    await db.close().catch(() => {});
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
