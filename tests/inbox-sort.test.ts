import test from 'node:test';
import assert from 'node:assert/strict';
import { roomQuery } from '../services/inbox-rooms-service';
import { socialListConditions } from '../services/social-inbox-service';

test('收件箱和社媒列表默认显示最近消息，保留用户指定的排序', () => {
  const admin = { role: 'ADMIN', id: 'admin', name: 'Admin', email: 'admin@example.com' };
  for (const sort of [undefined, 'LATEST', 'OLDEST', 'EXPIRING']) {
    const query = sort ? { sort } : {};
    assert.equal(roomQuery.parse(query).sort, sort ?? 'LATEST');
    assert.equal(socialListConditions(admin, query).f.sort, sort ?? 'LATEST');
  }
});
