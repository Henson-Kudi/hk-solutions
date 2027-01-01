import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { AuthProvider, useAuth, useSession } from './auth-provider';
import { FakeAuth } from './fake-auth';
import { SessionStore } from './session-store';

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const ADA = {
  name: 'Ada Example',
  identifier: '+237600000001',
  password: PASSWORD,
};

function Status() {
  const session = useSession();
  return <p>{session.status}</p>;
}

function renderWith(store: SessionStore) {
  return render(
    <StrictMode>
      <AuthProvider store={store}>
        <Status />
      </AuthProvider>
    </StrictMode>,
  );
}

describe('the auth provider', () => {
  it('starts the session once, in StrictMode too, and shows each state', async () => {
    const port = new FakeAuth({ accounts: [ADA] });
    const store = new SessionStore({ port, askMs: 1 });
    renderWith(store);
    expect(screen.getByText('starting')).toBeTruthy();

    await screen.findByText('signed_out');
    expect(port.calls).toEqual(['refresh']);

    await act(() =>
      store.signInWithPassword({
        identifier: ADA.identifier,
        password: PASSWORD,
      }),
    );
    expect(screen.getByText('signed_in')).toBeTruthy();

    await act(() => store.signOut());
    expect(screen.getByText('signed_out')).toBeTruthy();
  });

  it('is needed above useAuth', () => {
    function Bare() {
      useAuth();
      return null;
    }
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Bare />)).toThrow('useAuth needs an AuthProvider');
  });
});
