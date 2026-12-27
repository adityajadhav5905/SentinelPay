// Runs a command with the shared backend/.env loaded.
// Prisma's CLI only looks for .env in this package's own folder, so we load
// backend/.env ourselves and pass it on. Usage: node scripts/with-env.js npx prisma db push
const path = require('path');
const { spawnSync } = require('child_process');

require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const [command, ...args] = process.argv.slice(2);
if (!command) {
    console.error('Usage: node scripts/with-env.js <command> [args...]');
    process.exit(1);
}

const result = spawnSync(command, args, { stdio: 'inherit', shell: true, env: process.env });
process.exit(result.status === null ? 1 : result.status);
