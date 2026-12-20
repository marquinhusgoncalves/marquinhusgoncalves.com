import React from 'react';
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';

const mockSubscribe = jest.fn();
const mockTrackEvent = jest.fn();

jest.mock('../services/newsletter', () => ({
  newsletterService: {
    subscribe: (...args: unknown[]) => mockSubscribe(...args),
    getSourceFromPath: jest.fn(() => 'home'),
    getTagsFromContext: jest.fn(() => []),
  },
  NewsletterError: class NewsletterError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  },
}));

jest.mock('../utils/analytics', () => ({
  trackEvent: (...args: unknown[]) => mockTrackEvent(...args),
}));

import NewsletterSignup from '../components/NewsletterSignup';

describe('NewsletterSignup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders email input', () => {
    render(<NewsletterSignup />);
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('does not call subscribe when email is empty', async () => {
    render(<NewsletterSignup />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => {
      expect(mockSubscribe).not.toHaveBeenCalled();
    });
  });

  it('calls trackEvent with newsletter_signup on successful subscription', async () => {
    mockSubscribe.mockResolvedValueOnce({ ok: true });
    render(<NewsletterSignup />);

    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'test@example.com' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button'));

    await waitFor(() => {
      expect(mockTrackEvent).toHaveBeenCalledWith(
        'newsletter_signup',
        expect.objectContaining({ variant: 'home' }),
      );
    });
  });

  const submit = () => {
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'test@example.com' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button'));
  };

  it.each([
    [{ ok: true, created: true, status: 'pending' }, 'success'],
    [{ ok: true, already: true, status: 'pending' }, 'pendingConfirmation'],
    [{ ok: true, already: true, status: 'confirmed' }, 'alreadySubscribed'],
  ])('shows the message for %o', async (response, key) => {
    mockSubscribe.mockResolvedValueOnce(response);
    render(<NewsletterSignup />);
    submit();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      `components.newsletter.messages.${key}`,
    );
  });

  it('keeps the confirmation message visible until the email changes', async () => {
    jest.useFakeTimers();
    try {
      mockSubscribe.mockResolvedValueOnce({ ok: true, created: true });
      render(<NewsletterSignup />);
      submit();
      await screen.findByRole('alert');

      act(() => {
        jest.advanceTimersByTime(60000);
      });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'components.newsletter.messages.success',
      );

      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: 'outro@example.com' },
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['invalid_email', 'BAD_REQUEST', 'emailInvalid'],
    ['bad_request', 'BAD_REQUEST', 'error'],
    ['mailerlite_error', 'BAD_GATEWAY', 'serverError'],
  ])(
    'maps the server error %s (%s) to its message',
    async (message, code, key) => {
      const { NewsletterError } = jest.requireMock('../services/newsletter');
      mockSubscribe.mockRejectedValueOnce(new NewsletterError(message, code));
      render(<NewsletterSignup />);
      submit();

      expect(await screen.findByRole('alert')).toHaveTextContent(
        `components.newsletter.messages.${key}`,
      );
      expect(mockTrackEvent).not.toHaveBeenCalled();
    },
  );

  it('shows the generic error when the service is not configured', async () => {
    const { NewsletterError } = jest.requireMock('../services/newsletter');
    mockSubscribe.mockRejectedValueOnce(
      new NewsletterError('missing url', 'CONFIG_ERROR'),
    );
    render(<NewsletterSignup />);

    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'test@example.com' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'components.newsletter.messages.error',
    );
    expect(mockTrackEvent).not.toHaveBeenCalled();
  });
});
