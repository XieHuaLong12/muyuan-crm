import { inboxSearch } from '@/lib/read-endpoint';
import { unifiedRooms } from '@/services/inbox-rooms-service';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return inboxSearch('inbox.rooms', request, unifiedRooms);
}
