import { readEndpoint } from '@/lib/read-endpoint';
import { notificationFeed } from '@/services/notification-service';

export const dynamic = 'force-dynamic';

export async function GET() {
  return readEndpoint('notifications', notificationFeed);
}
