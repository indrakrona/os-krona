import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { TasksService } from './tasks.service';

/** Every few minutes, makes the next copy of repeating tasks set "on schedule" whose date has come. */
@Injectable()
export class RepeatService implements OnModuleInit, OnModuleDestroy {
  private timers: NodeJS.Timeout[] = [];
  private log = new Logger('Repeat');

  constructor(private tasks: TasksService) {}

  onModuleInit() {
    if (process.env.DISABLE_DIGEST === '1') return;
    const run = () =>
      this.tasks
        .runScheduledRepeats()
        .then((n) => n && this.log.log(`Made ${n} repeating ${n === 1 ? 'task' : 'tasks'}`))
        .catch((e) => this.log.error(e.message));
    this.timers.push(setTimeout(run, 30_000), setInterval(run, 5 * 60_000));
  }

  onModuleDestroy() {
    for (const t of this.timers) clearTimeout(t);
  }
}
