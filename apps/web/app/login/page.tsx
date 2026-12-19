import { LoginForm } from './login-form.tsx'

export default function Login() {
  return (
    <main className="pair-page">
      <div className="pair">
        <h1>Screen Memory</h1>
        <p className="hint">Sign in with your passkey to see what your laptop remembers.</p>
        <LoginForm />
      </div>
    </main>
  )
}
