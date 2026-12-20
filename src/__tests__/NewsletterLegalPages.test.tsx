import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock(
  '../components/Layout',
  () =>
    function MockLayout({ children }: { children: React.ReactNode }) {
      return <div>{children}</div>;
    },
);
jest.mock(
  '../components/Seo',
  () =>
    function MockSeo({ title, path }: { title: string; path?: string }) {
      return <div data-testid="seo" data-title={title} data-path={path} />;
    },
);

import Privacy, { Head as PrivacyHead } from '../pages/newsletter/privacidade';
import Terms, { Head as TermsHead } from '../pages/newsletter/termos';

type TestProps = { pageContext: { language?: string } };

const pages = [
  {
    name: 'privacidade',
    key: 'privacy',
    Page: Privacy as unknown as React.FC<TestProps>,
    Head: PrivacyHead as unknown as React.FC<TestProps>,
  },
  {
    name: 'termos',
    key: 'terms',
    Page: Terms as unknown as React.FC<TestProps>,
    Head: TermsHead as unknown as React.FC<TestProps>,
  },
];

describe.each(pages)('Newsletter $name page', ({ name, key, Page, Head }) => {
  it('renders its content', () => {
    render(<Page pageContext={{ language: 'pt' }} />);
    expect(
      screen.getByRole('heading', { name: `pages.${key}.title` }),
    ).toBeInTheDocument();
  });

  it('does not render Seo inside the page body', () => {
    render(<Page pageContext={{ language: 'pt' }} />);
    expect(screen.queryByTestId('seo')).not.toBeInTheDocument();
  });

  it('renders Seo through the Head export in PT', () => {
    render(<Head pageContext={{ language: 'pt' }} />);
    const seo = screen.getByTestId('seo');
    expect(seo).toHaveAttribute('data-title', `pages.${key}.title`);
    expect(seo).toHaveAttribute('data-path', `/newsletter/${name}`);
  });

  it('falls back to the PT path when the page has no language context', () => {
    render(<Head pageContext={{}} />);
    expect(screen.getByTestId('seo')).toHaveAttribute(
      'data-path',
      `/newsletter/${name}`,
    );
  });

  it('renders Seo through the Head export in EN', () => {
    render(<Head pageContext={{ language: 'en' }} />);
    expect(screen.getByTestId('seo')).toHaveAttribute(
      'data-path',
      `/en/newsletter/${name}`,
    );
  });
});
