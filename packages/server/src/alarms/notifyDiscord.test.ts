import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'
import { mockClient } from 'aws-sdk-client-mock'
import type { SNSEvent } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handler } from './notifyDiscord.js'

const ssm = mockClient(SSMClient)
const fetchMock = vi.fn()

const event = (message: string) => ({ Records: [{ Sns: { Message: message } }] }) as unknown as SNSEvent
const sentContent = () => JSON.parse(fetchMock.mock.calls[0][1].body).content as string

beforeEach(() => {
  ssm.reset()
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'https://discord.test/hook' } })
  fetchMock.mockReset().mockResolvedValue({ ok: true, status: 204 })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('notifyDiscord', () => {
  it('posts a readable summary of the alarm to the webhook', async () => {
    await handler(
      event(
        JSON.stringify({
          AlarmName: 'HttpApiErrors',
          AlarmDescription: 'A REST request answered 5xx',
          NewStateValue: 'ALARM',
          NewStateReason: 'Threshold Crossed',
        })
      )
    )

    expect(fetchMock.mock.calls[0][0]).toBe('https://discord.test/hook')
    expect(sentContent()).toBe('**ALARM**: A REST request answered 5xx\nHttpApiErrors\nThreshold Crossed')
  })

  it('mentions whoever it is told to, so the message notifies', async () => {
    vi.stubEnv('DISCORD_MENTION', '@everyone')

    await handler(event('x'.repeat(3000)))

    expect(sentContent()).toBe(`@everyone ${'x'.repeat(1990)}`)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).allowed_mentions).toEqual({ parse: ['everyone'] })
  })

  it('passes a plain message through, cut to what Discord accepts', async () => {
    await handler(event('x'.repeat(3000)))

    expect(sentContent()).toBe('x'.repeat(2000))
  })

  it('does nothing when the stage has no webhook', async () => {
    ssm.on(GetParameterCommand).rejects(Object.assign(new Error('missing'), { name: 'ParameterNotFound' }))

    await handler(event('hello'))

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fails, so it is retried, on any other SSM error or a refusal from Discord', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 429 })
    await expect(handler(event('hello'))).rejects.toThrow('429')

    ssm.on(GetParameterCommand).rejects(new Error('AccessDenied'))
    await expect(handler(event('hello'))).rejects.toThrow('AccessDenied')
  })
})
