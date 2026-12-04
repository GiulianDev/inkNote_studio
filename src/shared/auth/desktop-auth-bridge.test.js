import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLoopbackCallbackUrls,
  buildDesktopAuthPayload
} from '../platform/desktop-bridge.js';

describe('desktop-auth-bridge helpers', () => {
  it('builds strict loopback callback URLs for valid ports only', () => {
    assert.deepEqual(buildLoopbackCallbackUrls(54321), [
      'http://127.0.0.1:54321/callback',
      'http://localhost:54321/callback'
    ]);
    assert.deepEqual(buildLoopbackCallbackUrls(80), []);
    assert.deepEqual(buildLoopbackCallbackUrls(70000), []);
    assert.deepEqual(buildLoopbackCallbackUrls(NaN), []);
  });

  it('normalizes desktop auth payload consistently', () => {
    assert.deepEqual(
      buildDesktopAuthPayload({
        state: 'abc_123456789012345',
        mode: 'contacts',
        idToken: 'id-1',
        accessToken: 'acc-2',
        email: 'user@example.com'
      }),
      {
        state: 'abc_123456789012345',
        mode: 'contacts',
        idToken: 'id-1',
        accessToken: 'acc-2',
        email: 'user@example.com',
        cancelled: false,
        error: '',
        errorMessage: ''
      }
    );

    assert.deepEqual(
      buildDesktopAuthPayload({
        state: 'abc_123456789012345',
        mode: 'unexpected',
        cancelled: true
      }),
      {
        state: 'abc_123456789012345',
        mode: 'signin',
        idToken: '',
        accessToken: '',
        email: '',
        cancelled: true,
        error: '',
        errorMessage: ''
      }
    );
  });
});
