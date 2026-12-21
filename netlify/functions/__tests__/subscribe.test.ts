/**
 * @jest-environment node
 */
import type { Context } from '@netlify/functions';

process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_KEY = 'test-anon-key';
process.env.ML_API_URL = 'https://connect.mailerlite.com/api';
process.env.ML_API_KEY = 'test-ml-key';
delete process.env.ML_GROUP_ID;

const mockMaybeSingle = jest.fn();
const mockInsert = jest.fn();
const mockUpdateEq = jest.fn();

jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: mockMaybeSingle }) }),
      insert: mockInsert,
      update: () => ({ eq: mockUpdateEq }),
    }),
  }),
}));

import handler from '../subscribe.mts';

const mockContext = { ip: '127.0.0.1' } as unknown as Context;

const makeRequest = (body: unknown, userAgent = 'jest-test') =>
  new Request('https://test.com/.netlify/functions/subscribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'user-agent': userAgent,
    },
    body: JSON.stringify(body),
  });

describe('subscribe handler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ id: '123' }), { status: 200 }),
      );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('validação de input', () => {
    it('retorna 400 se o email estiver ausente', async () => {
      mockMaybeSingle.mockResolvedValue({ data: null, error: null });
      const res = await handler(makeRequest({}), mockContext);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid_email');
    });

    it('retorna 400 se o email for inválido', async () => {
      const res = await handler(
        makeRequest({ email: 'nao-e-email' }),
        mockContext,
      );
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid_email');
    });

    it('retorna 400 se o body não for JSON válido', async () => {
      const req = new Request('https://test.com/.netlify/functions/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'nao-e-json{',
      });
      const res = await handler(req, mockContext);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe('invalid_json');
    });
  });

  describe('novo subscriber', () => {
    it('retorna 200 com created:true e chama Supabase insert + MailerLite', async () => {
      mockMaybeSingle.mockResolvedValue({ data: null, error: null });
      mockInsert.mockResolvedValue({ error: null });

      const res = await handler(
        makeRequest({ email: 'novo@example.com', source: 'blog' }),
        mockContext,
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.created).toBe(true);
      expect(body.status).toBe('pending');

      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'novo@example.com',
          status: 'pending',
          consent_ip: '127.0.0.1',
          consent_user_agent: 'jest-test',
        }),
      );

      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/subscribers'),
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('normaliza o email para lowercase', async () => {
      mockMaybeSingle.mockResolvedValue({ data: null, error: null });
      mockInsert.mockResolvedValue({ error: null });

      await handler(makeRequest({ email: 'TESTE@EXAMPLE.COM' }), mockContext);

      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'teste@example.com' }),
      );
    });
  });

  describe('subscriber já existente', () => {
    it('retorna 200 com already:true se já estiver confirmado', async () => {
      mockMaybeSingle.mockResolvedValue({
        data: { email: 'existente@example.com', status: 'confirmed' },
        error: null,
      });
      mockUpdateEq.mockResolvedValue({ error: null });

      const res = await handler(
        makeRequest({ email: 'existente@example.com' }),
        mockContext,
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.already).toBe(true);
      expect(body.status).toBe('confirmed');
    });

    it('retorna 200 com already:true se já estiver pendente', async () => {
      mockMaybeSingle.mockResolvedValue({
        data: { email: 'pendente@example.com', status: 'pending' },
        error: null,
      });

      const res = await handler(
        makeRequest({ email: 'pendente@example.com' }),
        mockContext,
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.already).toBe(true);
      expect(body.status).toBe('pending');
      expect(mockInsert).not.toHaveBeenCalled();
    });

    it('sincroniza de novo com o MailerLite quem ainda está pendente', async () => {
      mockMaybeSingle.mockResolvedValue({
        data: { email: 'pendente@example.com', status: 'pending' },
        error: null,
      });

      await handler(
        makeRequest({ email: 'pendente@example.com' }),
        mockContext,
      );

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      const [, init] = (globalThis.fetch as jest.Mock).mock.calls[0];
      expect(JSON.parse(init.body)).toEqual(
        expect.objectContaining({
          email: 'pendente@example.com',
          status: 'unconfirmed',
        }),
      );
    });

    it.each([
      ['unsubscribed', true],
      ['junk', true],
      ['deleted', undefined],
      ['bounced', undefined],
      ['pending', undefined],
    ])(
      'com status %s envia resubscribe=%s ao MailerLite',
      async (status, expected) => {
        mockMaybeSingle.mockResolvedValue({
          data: { email: 'volta@example.com', status },
          error: null,
        });
        mockUpdateEq.mockResolvedValue({ error: null });

        const res = await handler(
          makeRequest({ email: 'volta@example.com' }),
          mockContext,
        );

        expect(res.status).toBe(200);
        const [, init] = (globalThis.fetch as jest.Mock).mock.calls[0];
        expect(JSON.parse(init.body).resubscribe).toBe(expected);
      },
    );

    it('não chama o MailerLite para quem já está confirmado', async () => {
      mockMaybeSingle.mockResolvedValue({
        data: { email: 'existente@example.com', status: 'confirmed' },
        error: null,
      });
      mockUpdateEq.mockResolvedValue({ error: null });

      await handler(
        makeRequest({ email: 'existente@example.com' }),
        mockContext,
      );

      expect(globalThis.fetch).not.toHaveBeenCalled();
    });
  });

  describe('erros de infraestrutura', () => {
    it('retorna 500 se o Supabase insert falhar', async () => {
      mockMaybeSingle.mockResolvedValue({ data: null, error: null });
      mockInsert.mockResolvedValue({ error: { message: 'db error' } });

      const res = await handler(
        makeRequest({ email: 'erro@example.com' }),
        mockContext,
      );

      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe('db_insert_error');
    });
  });

  describe('falhas do MailerLite', () => {
    const mockMailerLite = (body: string, status: number) =>
      jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(body, { status }));

    beforeEach(() => {
      mockMaybeSingle.mockResolvedValue({ data: null, error: null });
      mockInsert.mockResolvedValue({ error: null });
      jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    it.each([
      ['500', 'Internal Server Error', 500],
      ['401', '{"message":"Unauthenticated."}', 401],
      ['429', '{"message":"Too Many Attempts."}', 429],
      [
        '422 sem erro no email',
        '{"message":"The given data was invalid.","errors":{"groups.0":["invalid"]}}',
        422,
      ],
    ])(
      'retorna 502 quando o MailerLite responde %s',
      async (_, body, status) => {
        mockMailerLite(body, status);

        const res = await handler(
          makeRequest({ email: 'falha@example.com' }),
          mockContext,
        );

        expect(res.status).toBe(502);
        expect((await res.json()).error).toBe('mailerlite_error');
        expect(console.error).toHaveBeenCalledWith(
          'MailerLite error',
          status,
          body,
        );
      },
    );

    it('retorna 400 invalid_email quando o MailerLite recusa o email', async () => {
      mockMailerLite(
        '{"message":"The given data was invalid.","errors":{"email":["The email must be a valid email address."]}}',
        422,
      );

      const res = await handler(
        makeRequest({ email: 'recusado@example.com' }),
        mockContext,
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('invalid_email');
    });

    it('retorna 502 quando o MailerLite não responde a tempo', async () => {
      const abort = new Error('aborted');
      abort.name = 'AbortError';
      jest.spyOn(globalThis, 'fetch').mockRejectedValue(abort);

      const res = await handler(
        makeRequest({ email: 'lento@example.com' }),
        mockContext,
      );

      expect(res.status).toBe(502);
      expect(console.error).toHaveBeenCalledWith(
        'MailerLite request failed:',
        'timeout',
      );
    });

    it('retorna 502 quando o reenvio para um pendente falha', async () => {
      mockMaybeSingle.mockResolvedValue({
        data: { email: 'pendente@example.com', status: 'pending' },
        error: null,
      });
      mockMailerLite('Internal Server Error', 500);

      const res = await handler(
        makeRequest({ email: 'pendente@example.com' }),
        mockContext,
      );

      expect(res.status).toBe(502);
    });
  });

  describe('erros de configuração', () => {
    it('retorna 500 se as variáveis de ambiente estiverem em falta', async () => {
      const originalUrl = process.env.SUPABASE_URL;
      delete process.env.SUPABASE_URL;

      const res = await handler(
        makeRequest({ email: 'test@example.com' }),
        mockContext,
      );

      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe('configuration_error');

      process.env.SUPABASE_URL = originalUrl;
    });
  });
});
