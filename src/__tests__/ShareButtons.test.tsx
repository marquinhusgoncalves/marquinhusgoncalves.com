import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';

import ShareButtons from '../components/ShareButtons';
import ShareButton from '../components/ShareButton';

const fullUrl = 'https://www.marquinhusgoncalves.com/blog/my-post';

const openSpy = jest.fn(() => ({ closed: true }) as Window);

beforeEach(() => {
  openSpy.mockClear();
  window.open = openSpy as unknown as typeof window.open;
});

const lastSharedUrl = (): URL => {
  expect(openSpy).toHaveBeenCalledTimes(1);
  const [link] = openSpy.mock.calls[0] as unknown as [string];
  return new URL(link);
};

describe('ShareButtons', () => {
  const renderButtons = () =>
    render(
      <ShareButtons
        url="/blog/my-post/"
        title="My post"
        description="About my post"
        hashtags={['react']}
        via="marquinhusgonc"
      />,
    );

  it('shares the title, hashtags and author on X', async () => {
    renderButtons();
    await userEvent.click(
      screen.getByRole('button', { name: 'components.shareButtons.twitter' }),
    );

    const link = lastSharedUrl();
    expect(link.origin + link.pathname).toBe('https://x.com/intent/post');
    expect(link.searchParams.get('url')).toBe(fullUrl);
    expect(link.searchParams.get('text')).toBe('My post #react');
    expect(link.searchParams.get('via')).toBe('marquinhusgonc');
  });

  it('shares the title as the WhatsApp message', async () => {
    renderButtons();
    await userEvent.click(
      screen.getByRole('button', { name: 'components.shareButtons.whatsapp' }),
    );

    const link = lastSharedUrl();
    expect(link.searchParams.get('text')).toBe(`My post ${fullUrl}`);
  });

  it('shares the title as the Telegram text', async () => {
    renderButtons();
    await userEvent.click(
      screen.getByRole('button', { name: 'components.shareButtons.telegram' }),
    );

    const link = lastSharedUrl();
    expect(link.searchParams.get('url')).toBe(fullUrl);
    expect(link.searchParams.get('text')).toBe('My post');
  });

  it('shares only the url on LinkedIn', async () => {
    renderButtons();
    await userEvent.click(
      screen.getByRole('button', { name: 'components.shareButtons.linkedin' }),
    );

    const link = lastSharedUrl();
    expect(link.searchParams.get('url')).toBe(fullUrl);
  });
});

describe('ShareButton', () => {
  it('gives icon only share buttons an accessible name and shares on X', async () => {
    render(<ShareButton url="/blog/my-post/" title="My post" />);

    for (const name of [
      'Share on Facebook',
      'Share on LinkedIn',
      'Share on Telegram',
    ]) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }

    await userEvent.click(screen.getByRole('button', { name: 'Share on X' }));

    const link = lastSharedUrl();
    expect(link.searchParams.get('url')).toBe(fullUrl);
    expect(link.searchParams.get('text')).toBe('My post ');
  });
});
