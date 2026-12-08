import { createApp } from './app';
import { PeopleService } from './core/people.service';

async function main() {
  const { app } = await createApp();
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  console.log(`K-OS is running on port ${port}`);
  if (process.env.RECOVER_EMAIL) {
    const link = await app.get(PeopleService).recoveryLink(process.env.RECOVER_EMAIL);
    console.log(link ? `RECOVERY reset link for ${process.env.RECOVER_EMAIL} (1 hour, single use): ${link}` : `RECOVERY: no active person with email ${process.env.RECOVER_EMAIL}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
