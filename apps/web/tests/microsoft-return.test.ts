import assert from 'node:assert/strict';
import test from 'node:test';
import { readMicrosoftReturn } from '../src/microsoft-return';

test('only a return from the Microsoft callback is recognised', () => {
  assert.deepEqual(readMicrosoftReturn('https://samvev.test.invalid/#microsoft-login=synthetic%2Dtoken'), { completionToken: 'synthetic-token' });
  assert.equal((readMicrosoftReturn('https://samvev.test.invalid/?microsoft=denied') as { error: Error }).error.message, 'microsoftLoginDenied');
  assert.equal((readMicrosoftReturn('https://samvev.test.invalid/?microsoft=expired') as { error: Error }).error.message, 'microsoft_login_state_invalid');
  assert.equal(readMicrosoftReturn('https://samvev.test.invalid/?microsoft=other#calendar-oauth=x'), undefined);
});
