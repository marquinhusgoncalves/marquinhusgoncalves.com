/**
 * @jest-environment node
 */
import { createHmac } from 'node:crypto';
import type { Context } from '@netlify/functions';

process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_KEY = 'test-anon-key';

const SECRET = 'plain-webhook-secret';
const BATCH_SECRET = 'batch-webhook-secret';

const mockUpdate = jest.fn();
const mockUpdateEq = jest.fn();
const mockDeleteEq = jest.fn();

jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      update: (values: unknown) => {
        mockUpdate(values);
        return { eq: mockUpdateEq };
      },
      delete: () => ({ eq: mockDeleteEq }),
    }),
  }),
}));

import handler from '../webhook-mailerlite.mts';

const context = {} as Context;

const sign = (body: string, secret = SECRET) =>
  createHmac('sha256', secret).update(body).digest('hex');

const makeRequest = (payload: unknown, secret = SECRET) => {
  const body = JSON.stringify(payload);
  return new Request('https://test.com/.netlify/functions/webhook-mailerlite', {
    method: 'POST',
    headers: { Signature: sign(body, secret) },
    body,
  });
};

describe('webhook-mailerlite handler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.ML_WEBHOOK_SECRET = SECRET;
    process.env.ML_WEBHOOK_BATCH_SECRET = BATCH_SECRET;
    mockUpdateEq.mockResolvedValue({ error: null });
    mockDeleteEq.mockResolvedValue({ error: null });
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('assinatura', () => {
    it('retorna 403 com assinatura inválida', async () => {
      const req = new Request('https://test.com/webhook', {
        method: 'POST',
        headers: { Signature: 'a'.repeat(64) },
        body: JSON.stringify({ event: 'subscriber.active', email: 'a@b.co' }),
      });

      const res = await handler(req, context);

      expect(res.status).toBe(403);
      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('aceita a assinatura do webhook batchable', async () => {
      const res = await handler(
        makeRequest(
          { event: 'subscriber.active', email: 'a@b.co' },
          BATCH_SECRET,
        ),
        context,
      );

      expect(res.status).toBe(200);
    });

    it('funciona só com ML_WEBHOOK_SECRET definido', async () => {
      delete process.env.ML_WEBHOOK_BATCH_SECRET;

      const res = await handler(
        makeRequest({ event: 'subscriber.active', email: 'a@b.co' }),
        context,
      );

      expect(res.status).toBe(200);
    });

    it('retorna 500 sem nenhum secret configurado', async () => {
      delete process.env.ML_WEBHOOK_SECRET;
      delete process.env.ML_WEBHOOK_BATCH_SECRET;

      const res = await handler(
        makeRequest({ event: 'subscriber.active', email: 'a@b.co' }),
        context,
      );

      expect(res.status).toBe(500);
    });
  });

  describe('eventos', () => {
    it.each([
      ['subscriber.active', { status: 'confirmed' }, 'confirmed_at'],
      [
        'subscriber.unsubscribed',
        { status: 'unsubscribed' },
        'unsubscribed_at',
      ],
      ['subscriber.bounced', { status: 'bounced' }, undefined],
      ['subscriber.spam_reported', { status: 'junk' }, undefined],
    ])('%s grava %o', async (event, expected, timestampField) => {
      const res = await handler(
        makeRequest({ event, email: 'Pessoa@Example.com' }),
        context,
      );

      expect(res.status).toBe(200);
      const [values] = mockUpdate.mock.calls[0];
      expect(values).toEqual(expect.objectContaining(expected));
      if (timestampField) {
        expect(typeof values[timestampField]).toBe('string');
      }
      expect(mockUpdateEq).toHaveBeenCalledWith('email', 'pessoa@example.com');
    });

    it('subscriber.deleted marca como deleted', async () => {
      const res = await handler(
        makeRequest({
          type: 'subscriber.deleted',
          subscriber: { email: 'saiu@example.com', forget_at: null },
        }),
        context,
      );

      expect(res.status).toBe(200);
      expect(mockUpdate).toHaveBeenCalledWith({ status: 'deleted' });
      expect(mockDeleteEq).not.toHaveBeenCalled();
    });

    it('subscriber.deleted com forget_at apaga a linha', async () => {
      const res = await handler(
        makeRequest({
          type: 'subscriber.deleted',
          subscriber: {
            email: 'esquecido@example.com',
            forget_at: '2024-05-28T10:30:29.000000Z',
          },
        }),
        context,
      );

      expect(res.status).toBe(200);
      expect(mockDeleteEq).toHaveBeenCalledWith(
        'email',
        'esquecido@example.com',
      );
      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('processa todos os eventos de um lote', async () => {
      const res = await handler(
        makeRequest({
          events: [
            {
              type: 'subscriber.spam_reported',
              subscriber: { email: 'um@example.com' },
            },
            {
              type: 'subscriber.deleted',
              subscriber: {
                email: 'dois@example.com',
                forget_at: '2024-05-28T10:30:29.000000Z',
              },
            },
          ],
          total: 2,
        }),
        context,
      );

      expect(res.status).toBe(200);
      expect(mockUpdateEq).toHaveBeenCalledWith('email', 'um@example.com');
      expect(mockDeleteEq).toHaveBeenCalledWith('email', 'dois@example.com');
    });

    it.each([
      ['evento desconhecido', { event: 'campaign.sent', email: 'a@b.co' }],
      ['payload sem email', { event: 'subscriber.active' }],
    ])('ignora %s sem tocar no banco', async (_, payload) => {
      const res = await handler(makeRequest(payload), context);

      expect(res.status).toBe(200);
      expect(mockUpdate).not.toHaveBeenCalled();
      expect(mockDeleteEq).not.toHaveBeenCalled();
    });
  });

  it('responde 200 a um corpo assinado que não é JSON', async () => {
    const body = 'nao-e-json{';
    const req = new Request('https://test.com/webhook', {
      method: 'POST',
      headers: { Signature: sign(body) },
      body,
    });

    const res = await handler(req, context);

    expect(res.status).toBe(200);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  describe('falhas do banco', () => {
    it('retorna 500 para o MailerLite tentar de novo', async () => {
      mockUpdateEq.mockResolvedValue({ error: { message: 'check violation' } });

      const res = await handler(
        makeRequest({ event: 'subscriber.spam_reported', email: 'a@b.co' }),
        context,
      );

      expect(res.status).toBe(500);
      expect(console.error).toHaveBeenCalledWith(
        'webhook_db_error',
        'subscriber.spam_reported',
        { message: 'check violation' },
      );
    });

    it('retorna 500 se um evento do lote falhar', async () => {
      mockDeleteEq.mockResolvedValue({ error: { message: 'db down' } });

      const res = await handler(
        makeRequest({
          events: [
            { type: 'subscriber.active', subscriber: { email: 'ok@b.co' } },
            {
              type: 'subscriber.deleted',
              subscriber: { email: 'x@b.co', forget_at: '2024-01-01' },
            },
          ],
        }),
        context,
      );

      expect(res.status).toBe(500);
    });

    it('retorna 500 se o cliente do banco lançar exceção', async () => {
      mockUpdateEq.mockRejectedValue(new Error('network'));

      const res = await handler(
        makeRequest({ event: 'subscriber.active', email: 'a@b.co' }),
        context,
      );

      expect(res.status).toBe(500);
    });
  });
});
