import styles from './login.module.css'
import { LoginForm } from './login-form.tsx'

export default function Login() {
  return (
    <main className={styles.page}>
      <h1>Screen Memory</h1>
      <LoginForm />
    </main>
  )
}
