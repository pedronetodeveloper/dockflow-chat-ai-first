import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';

export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  if (isMemoryStubMode()) {
    return Response.json(
      { status: 'ok', api: 'up', persistence: 'memory_stub' },
      { status: 200 },
    );
  }

  try {
    const db = await getMongoDb();
    await db.command({ ping: 1 });
    return Response.json(
      { status: 'ok', api: 'up', persistence: 'mongodb' },
      { status: 200 },
    );
  } catch {
    return Response.json(
      { status: 'degraded', api: 'up', persistence: 'down' },
      { status: 503 },
    );
  }
}
