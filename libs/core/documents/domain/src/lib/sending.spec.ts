import {
  MESSAGE_NAME_MAX,
  mailtoLinkOf,
  nameForMessage,
  shareMessageOf,
  whatsappLinkOf,
} from './sending';

/** The words and links a document is sent with (ADR 0044). Every name here is invented. */

const URL = 'https://app.example/d/hkd_token';

describe('the message with a shared document', () => {
  it('names the business and the document, in the customer’s language', () => {
    expect(
      shareMessageOf({
        locale: 'fr',
        businessName: 'Boutique Étoile',
        title: 'Facture',
        number: 'INV-000042',
        url: URL,
      }),
    ).toEqual({
      subject: 'Facture INV-000042 de Boutique Étoile',
      text: `Boutique Étoile : voici votre Facture INV-000042.\n${URL}`,
      parameters: ['Boutique Étoile', 'Facture INV-000042', URL],
    });
    expect(
      shareMessageOf({
        locale: 'en',
        businessName: 'Star Shop',
        title: 'Invoice',
        number: 'INV-000042',
        url: URL,
      }),
    ).toMatchObject({
      subject: 'Invoice INV-000042 from Star Shop',
      text: `Star Shop: here is your Invoice INV-000042.\n${URL}`,
    });
  });

  it('leaves the number out when the document has none, and speaks English for Arabic for now', () => {
    expect(
      shareMessageOf({
        locale: 'ar',
        businessName: 'Star Shop',
        title: 'Quote',
        number: null,
        url: URL,
      }).subject,
    ).toBe('Quote from Star Shop');
  });

  it('keeps a business’s name to one short line, whatever was typed', () => {
    expect(
      nameForMessage(
        `  Star\n\tShop${String.fromCharCode(0x200b)}  Ltd `,
        'en',
      ),
    ).toBe('Star Shop Ltd');
    expect(nameForMessage('x'.repeat(200), 'en')).toHaveLength(
      MESSAGE_NAME_MAX,
    );
    expect(nameForMessage(' \n ', 'en')).toBe('A business');
    expect(nameForMessage('', 'fr')).toBe('Une entreprise');
  });

  it('does not let a name that looks like a blank change the message', () => {
    const message = shareMessageOf({
      locale: 'en',
      businessName: '{link}',
      title: 'Invoice',
      number: null,
      url: URL,
    });
    expect(message.text).toBe(`{link}: here is your Invoice.\n${URL}`);
  });
});

describe('opening the merchant’s own app', () => {
  it('opens WhatsApp to the customer’s number, digits only, with the message', () => {
    expect(
      whatsappLinkOf(
        '+237 6 00 00 00 01',
        'Voici votre Facture.\nhttps://x/d/t?a=1&b=2',
      ),
    ).toBe(
      'https://wa.me/237600000001?text=Voici%20votre%20Facture.%0Ahttps%3A%2F%2Fx%2Fd%2Ft%3Fa%3D1%26b%3D2',
    );
  });

  it('opens WhatsApp to pick a contact when no number is given', () => {
    expect(whatsappLinkOf(null, 'Hi')).toBe('https://wa.me/?text=Hi');
  });

  it('opens the mail app with the subject and body, encoded', () => {
    expect(
      mailtoLinkOf(
        'client+test@example.com',
        'Facture & reçu',
        'Ligne 1\nLigne 2',
      ),
    ).toBe(
      'mailto:client%2Btest%40example.com?subject=Facture%20%26%20re%C3%A7u&body=Ligne%201%0ALigne%202',
    );
    expect(mailtoLinkOf(null, 'S', 'B')).toBe('mailto:?subject=S&body=B');
  });
});
