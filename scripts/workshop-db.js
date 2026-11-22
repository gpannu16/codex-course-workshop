const { execFileSync } = require('node:child_process');
const path = require('node:path');

const [action, database] = process.argv.slice(2);
const composeArgs = [
  'compose',
  '-f',
  path.join(__dirname, '..', 'docker-compose.yml'),
];

function runCompose(args, options = {}) {
  return execFileSync('docker', [...composeArgs, ...args], {
    stdio: 'inherit',
    ...options,
  });
}

function ensurePostgres() {
  runCompose(['up', '-d', '--wait', 'postgres']);
}

function main() {
  if (!/^auction_part_[1-8]$/.test(database || '')) {
    console.error(
      'Expected a workshop database name from auction_part_1 through auction_part_8.',
    );
    process.exitCode = 1;
    return;
  }

  if (action === 'up' || action === 'drop') {
    ensurePostgres();

    if (action === 'drop') {
      runCompose([
        'exec',
        '-T',
        'postgres',
        'dropdb',
        '-U',
        'auction',
        '--if-exists',
        '--force',
        database,
      ]);
      return;
    }

    const result = runCompose(
      [
        'exec',
        '-T',
        'postgres',
        'psql',
        '-U',
        'auction',
        '-d',
        'postgres',
        '-tAc',
        `SELECT 1 FROM pg_database WHERE datname = '${database}'`,
      ],
      { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] },
    );

    if (!result.split(/\r?\n/).some((line) => line.trim() === '1')) {
      runCompose([
        'exec',
        '-T',
        'postgres',
        'createdb',
        '-U',
        'auction',
        database,
      ]);
    }
    return;
  }

  console.error(`Usage: ${process.argv[1]} {up|drop} auction_part_N`);
  process.exitCode = 1;
}

main();
