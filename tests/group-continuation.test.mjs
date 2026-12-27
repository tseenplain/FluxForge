import assert from 'node:assert/strict'
import test from 'node:test'
import { subscriptionAddress } from '../src/codec.ts'

test('HTTP(S) 订阅地址接受标准 Base64、Base64URL，拒绝其他内容', () => {
  const url = 'https://demo.example.com/sub?token=synthetic'
  assert.equal(subscriptionAddress(url), url)
  assert.equal(subscriptionAddress(Buffer.from(url).toString('base64')), url)
  assert.equal(subscriptionAddress(Buffer.from(url).toString('base64url')), url)
  for (const invalid of ['not a url', Buffer.from('ftp://example.com/a').toString('base64'), 'https://user@example.com/', 'https://example.com:99999']) {
    assert.throws(() => subscriptionAddress(invalid), /订阅地址/)
  }
})
