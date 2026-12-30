import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'
import type { SNSEvent } from 'aws-lambda'

const ssm = new SSMClient({})

async function readWebhookUrl(): Promise<string | undefined> {
  try {
    const res = await ssm.send(
      new GetParameterCommand({ Name: process.env.DISCORD_WEBHOOK_PARAM, WithDecryption: true })
    )
    return res.Parameter?.Value
  } catch (err) {
    // A stage without the parameter has Discord turned off.
    if ((err as Error).name === 'ParameterNotFound') return undefined
    throw err
  }
}

/** CloudWatch sends its alarm as JSON; anything else (a hand-published test) is passed through. */
function describe(message: string): string {
  try {
    const { AlarmName, AlarmDescription, NewStateValue, NewStateReason } = JSON.parse(message)
    if (AlarmName) return `**${NewStateValue}**: ${AlarmDescription}\n${AlarmName}\n${NewStateReason}`
  } catch {
    // Not JSON.
  }
  return message
}

export async function handler(event: SNSEvent): Promise<void> {
  const url = await readWebhookUrl()
  if (!url) {
    console.log('no Discord webhook configured, skipping')
    return
  }

  // Without a mention, Discord only notifies if the channel is set to all
  // messages. @everyone rather than @here, which skips anyone offline or idle.
  const mention = process.env.DISCORD_MENTION ? `${process.env.DISCORD_MENTION} ` : ''

  for (const record of event.Records) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // Discord rejects content over 2000 characters.
      body: JSON.stringify({
        content: (mention + describe(record.Sns.Message)).slice(0, 2000),
        // Only the mention above may ping, whatever an alarm's text holds.
        allowed_mentions: { parse: mention ? ['everyone'] : [] },
      }),
    })
    // Throwing makes Lambda retry the delivery.
    if (!res.ok) throw new Error(`Discord answered ${res.status}`)
  }
}
