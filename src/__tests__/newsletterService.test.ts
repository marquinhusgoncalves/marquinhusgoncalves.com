const mockCaptureException = jest.fn();

jest.mock('@sentry/gatsby', () => ({
  captureException: (...args: unknown[]) => mockCaptureException(...args),
}));

import { newsletterService, NewsletterError } from '../services/newsletter';

const ENV_KEY = 'GATSBY_NETLIFY_FUNCTIONS_URL';
const originalEnv = process.env[ENV_KEY];
const originalFetch = global.fetch;

const mockFetch = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch as unknown as typeof fetch;
});

afterEach(() => {
  if (originalEnv === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = originalEnv;
  }
  global.fetch = originalFetch;
});

describe('newsletterService without the functions URL', () => {
  beforeEach(() => {
    delete process.env[ENV_KEY];
  });

  it('can be imported without throwing', async () => {
    await jest.isolateModulesAsync(async () => {
      await expect(import('../services/newsletter')).resolves.toHaveProperty(
        'newsletterService',
      );
    });
  });

  it('rejects subscribe with a CONFIG_ERROR and never calls fetch', async () => {
    const result = newsletterService.subscribe({ email: 'a@b.co' });

    await expect(result).rejects.toBeInstanceOf(NewsletterError);
    await expect(result).rejects.toHaveProperty('code', 'CONFIG_ERROR');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('reports the configuration error to Sentry', async () => {
    await expect(
      newsletterService.subscribe({ email: 'a@b.co' }),
    ).rejects.toThrow();

    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CONFIG_ERROR' }),
    );
  });
});

describe('newsletterService with the functions URL', () => {
  it('reads the URL at call time, after the module was imported', async () => {
    process.env[ENV_KEY] = 'https://functions.test';
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    });

    await expect(
      newsletterService.subscribe({ email: 'a@b.co' }),
    ).resolves.toEqual({ ok: true });

    expect(mockFetch).toHaveBeenCalledWith(
      'https://functions.test/subscribe',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(mockCaptureException).not.toHaveBeenCalled();
  });
});
