import { unauthenticated } from '@hk/platform/errors';

type Headers = Readonly<Record<string, string | string[] | undefined>>;

/**
 * The scheme in any case, as HTTP has it. The token is at most 512
 * characters, and has nothing in it but printable characters: anything
 * else is no session token, and is not sent on to be checked.
 */
const BEARER = /^Bearer ([\x21-\x7e]{1,512})$/i;

/**
 * The access token of a request (`Authorization: Bearer …`). Without one
 * the answer is 401, and nobody is asked: there is nobody to ask about.
 */
export const accessTokenOf = (headers: Headers): string => {
  const sent = headers['authorization'];
  const token = BEARER.exec(typeof sent === 'string' ? sent : '')?.[1];
  if (token === undefined) {
    throw unauthenticated();
  }
  return token;
};
