const { execFileSync } = require('node:child_process');
const path = require('node:path');

const databaseName = 'auction_part_6';
const composeArgs = [
  'compose',
  '-p',
  'auction-part-6',
  '-f',
  path.join(__dirname, '..', 'docker-compose.yml'),
];

function runCompose(args, options = {}) {
  return execFileSync('docker', [...composeArgs, ...args], { stdio: 'inherit', ...options });
}

function ensurePostgres() {
  runCompose(['up', '-d', '--wait', 'postgres', 'rabbitmq']);
}

function ensureDatabase() {
  const result = runCompose(
    ['exec', '-T', 'postgres', 'psql', '-U', 'auction', '-d', 'postgres', '-tAc',
      `SELECT 1 FROM pg_database WHERE datname = '${databaseName}'`],
    { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] },
  );
  if (!result.split(/\r?\n/).some((line) => line.trim() === '1')) {
    runCompose(['exec', '-T', 'postgres', 'createdb', '-U', 'auction', databaseName]);
  }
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
    ensureDatabase();
  } else {
    runCompose(['exec', '-T', 'postgres', 'dropdb', '-U', 'auction', '--if-exists', '--force', databaseName]);
  }
}

main();
