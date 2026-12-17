import { contentDisposition } from './file-response';

describe('how a file is offered for download', () => {
  it('shows an image where it is opened, and has anything else saved', () => {
    expect(
      contentDisposition({ name: 'logo.png', contentType: 'image/png' }),
    ).toBe(`inline; filename="logo.png"; filename*=UTF-8''logo.png`);
    expect(
      contentDisposition({ name: 'scan.pdf', contentType: 'application/pdf' }),
    ).toBe(`attachment; filename="scan.pdf"; filename*=UTF-8''scan.pdf`);
  });

  it('gives a name in plain ASCII for old clients, and in full as UTF-8', () => {
    expect(
      contentDisposition({
        name: "Reçu d'Élodie (1).pdf",
        contentType: 'application/pdf',
      }),
    ).toBe(
      `attachment; filename="Re_u d'_lodie (1).pdf"; filename*=UTF-8''Re%C3%A7u%20d%27%C3%89lodie%20%281%29.pdf`,
    );
  });

  it('keeps a percent sign out of the plain name, where a client might decode it', () => {
    expect(
      contentDisposition({
        name: '100% paid.pdf',
        contentType: 'application/pdf',
      }),
    ).toBe(
      `attachment; filename="100_ paid.pdf"; filename*=UTF-8''100%25%20paid.pdf`,
    );
  });
});
