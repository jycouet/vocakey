// The transcriptions' queue: bun-boss on SQLite in memory. No database server, and nothing on disk.
//
// A job is an id and nothing else. The recording it stands for stays in the service's own memory (service.ts), and
// the job's row is deleted the moment the job ends, so that not even the id is kept. bun-boss hands the jobs out in
// the order they came, `concurrency` at a time: one worker each.
//
// bun-boss's workers poll, and on SQLite nothing can tell them of a new job (there is no LISTEN/NOTIFY). So add()
// wakes each worker itself (notifyWorker), and a job is picked up within a few milliseconds; the poll is only a
// backstop. A worker that finishes a job asks for the next at once, without waiting for its poll, as long as the job
// was settled: so run() must never throw, and its errors go to onError instead. Nothing is ever retried.

import { SQL } from 'bun';
import { BunBoss, fromBunSqlite } from 'bun-boss';

const QUEUE = 'transcribe';
/** The workers' poll, in seconds: only a backstop for a wake-up that went missing. */
const POLL_S = 2;

export interface JobQueueOptions {
	/** How many jobs run at a time. */
	concurrency: number;
	/** Does a job. It is called when the job's turn comes. */
	run: (id: string) => Promise<void>;
	/** A job that runs longer than this many seconds is given up on, so that its place goes to the next. */
	expireSeconds?: number;
	/** bun-boss's own errors, and what run() threw. */
	onError?: (error: Error) => void;
}

export interface JobQueue {
	/** Puts a job at the end of the queue, and wakes the workers. `id` is a UUID. */
	add(id: string): Promise<void>;
	/** Takes a job out of the queue. One that has started is the caller's to stop. */
	remove(id: string): Promise<void>;
	stop(): Promise<void>;
	/** Where SQLite keeps the queue: '' for memory. For the tests. */
	file(): Promise<string>;
	/** How many jobs bun-boss has a row for, in any state. For the tests. */
	jobs(): Promise<number>;
}

export async function startQueue(options: JobQueueOptions): Promise<JobQueue> {
	const onError = options.onError ?? (() => {});
	const sql = new SQL('sqlite://:memory:');
	// No cron jobs here (schedule). Maintenance stays on (supervise): it is what gives up on a job that never ends
	const boss = new BunBoss({ backend: 'sqlite', db: fromBunSqlite(sql), schedule: false });
	boss.on('error', onError);
	await boss.start();
	await boss.createQueue(QUEUE, {
		retryLimit: 0,
		expireInSeconds: options.expireSeconds ?? 120,
		// A job that has waited this long loses its row, and would never start. The service sets no time on a
		// wait (service.ts), so this is far beyond any there can be: a day. A row nobody took or deleted (there
		// should be none) goes then too
		retentionSeconds: 24 * 60 * 60,
		deleteAfterSeconds: 60
	});

	const workers: string[] = [];
	for (let i = 0; i < options.concurrency; i++) {
		workers.push(
			await boss.work<{ id: string }>(QUEUE, { pollingIntervalSeconds: POLL_S }, async ([job]) => {
				try {
					await options.run(job.data.id);
				} catch (error) {
					onError(error instanceof Error ? error : new Error(String(error)));
				} finally {
					await boss.deleteJob(QUEUE, job.id).catch(onError);
				}
			})
		);
	}

	/** bun-boss takes the highest priority first, then the oldest: counting down makes the order of arrival exact. */
	let priority = 0;

	return {
		async add(id) {
			await boss.send(QUEUE, { id }, { id, priority: priority-- });
			for (const worker of workers) boss.notifyWorker(worker);
		},
		async remove(id) {
			await boss.deleteJob(QUEUE, id);
		},
		async stop() {
			await boss.stop({ graceful: false });
			await sql.close();
		},
		async file() {
			const rows: { name: string; file: string }[] = await sql.unsafe('PRAGMA database_list');
			return rows.map((row) => row.file).join('');
		},
		async jobs() {
			return (await boss.findJobs(QUEUE)).length;
		}
	};
}
