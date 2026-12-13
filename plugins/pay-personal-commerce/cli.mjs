import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { configFromEnv, ConnectorError, reconcile } from './connector.mjs';

const help = 'node plugins/pay-personal-commerce/cli.mjs <link|check|watch> <order-id>';

export async function run(args, env, { fetchFn = fetch, wait = sleep } = {}) {
  const [action, id] = args;
  if (args.length !== 2 || !['link', 'check', 'watch'].includes(action)) throw new ConnectorError(help);
  const config = configFromEnv(env);
  const check = () => reconcile(config, id, { issue: action === 'link', fetchFn });
  let result = await check();
  if (action === 'watch') {
    for (let n = 0; n < 60 && result.state === 'awaiting_payment'; n++) {
      await wait(15_000);
      result = await check();
    }
  }
  return result;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv[2] === '--help') console.log(help);
    else {
      const result = await run(process.argv.slice(2), process.env);
      console.log(JSON.stringify(result, null, 2));
      if (result.state === 'review_required' || result.state === 'no_link') process.exitCode = 2;
    }
  } catch (error) {
    console.error(error instanceof ConnectorError ? error.message : 'Không đọc được phản hồi. Chạy check trước khi thử lại.');
    process.exitCode = 1;
  }
}
