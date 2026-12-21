import { describe, expect, it } from 'vitest'
import { json, parseJsonBody } from './http.js'

describe('parseJsonBody', () => {
  it('parses a JSON body', () => {
    expect(parseJsonBody('{"a":1}')).toEqual({ a: 1 })
  })

  it('treats a missing body as an empty object', () => {
    expect(parseJsonBody(undefined)).toEqual({})
    expect(parseJsonBody('')).toEqual({})
  })

  it('treats a malformed body as an empty object, so validation reports it', () => {
    expect(parseJsonBody('{not json')).toEqual({})
  })
})

describe('json', () => {
  it('sets the status, content type and serialized body', () => {
    expect(json(201, { ok: true })).toEqual({
      statusCode: 201,
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}',
    })
  })

  it('includes cookies only when given', () => {
    expect(json(200, {}, ['a=b'])).toMatchObject({ cookies: ['a=b'] })
    expect(json(200, {})).not.toHaveProperty('cookies')
  })
})
