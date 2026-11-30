const { execFileSync } = require('node:child_process');
const path = require('node:path');

const databaseName = 'auction_part_8';
const rootComposeFile = path.join(__dirname, '..', '..', 'docker-compose.yml');
const partComposeFile = path.join(__dirname, '..', 'docker-compose.yml');
const rootComposeArgs = ['compose', '-f', rootComposeFile];
const partComposeArgs = ['compose', '-p', 'auction-part-8', '-f', partComposeFile];

function runDocker(args, options = {}) {
  return execFileSync('docker', args, { stdio: 'inherit', ...options });
}

function ensurePostgres() {
  runDocker([...rootComposeArgs, 'up', '-d', '--wait', 'postgres']);
}

function ensurePartInfrastructure() {
  runDocker([...partComposeArgs, 'up', '-d', '--wait', 'redis', 'rabbitmq', 'jaeger']);
}

function ensureDatabase() {
  const result = runDocker(
    [...rootComposeArgs, 'exec', '-T', 'postgres', 'psql', '-U', 'auction', '-d', 'postgres', '-tAc',
      `SELECT 1 FROM pg_database WHERE datname = '${databaseName}'`],
    { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] },
  );
  if (!result.split(/\r?\n/).some((line) => line.trim() === '1')) {
    runDocker([...rootComposeArgs, 'exec', '-T', 'postgres', 'createdb', '-U', 'auction', databaseName]);
  }
}

function dropDatabase() {
  runDocker([...rootComposeArgs, 'exec', '-T', 'postgres', 'dropdb', '-U', 'auction', '--if-exists', '--force', databaseName]);
}

function main() {
  const action = process.argv[2];
  if (action !== 'up' && action !== 'drop') {
    console.error(`Usage: ${process.argv[1]} {up|drop}`);
    process.exitCode = 1;
    return;
  }

  ensurePostgres();
  if (action === 'up') {
    ensurePartInfrastructure();
    ensureDatabase();
  } else {
    runDocker([...partComposeArgs, 'down', '-v']);
    dropDatabase();
  }
}

main();
