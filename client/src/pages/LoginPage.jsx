import { useState } from "react";

import { useAuth } from "../context/AuthContext.jsx";
import ErrorMessage from "../components/ErrorMessage.jsx";


export default function LoginPage({ navigate }) {
  const { login, signup, loading, error, user } = useAuth();

  const [mode, setMode] = useState("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("attendee");
  const [submitError, setSubmitError] = useState(null);

  async function handleSubmit(evt) {
    evt.preventDefault();
    setSubmitError(null);
    try {
      let result;
      if (mode === "login") {
        result = await login(email, password);
      } else {
        result = await signup(email, password, role, name);
      }
      // Role-based redirect after successful authentication.
      const target = result?.user?.role === "organizer"
        ? "/organizer"
        : result?.user?.role === "staff"
          ? "/staff"
          : "/";
      navigate(target);
    } catch {
      // error already set by AuthContext
    }
  }

  return (
    <div className="login-page">
      <div className="form">
        <h2>{mode === "login" ? "Sign in" : "Create an account"}</h2>

        {error && <ErrorMessage message={error} />}
        {submitError && <ErrorMessage message={submitError} />}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="login-email">Email</label>
            <input
              id="login-email"
              type="email"
              required
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value.trim().toLowerCase())}
            />
          </div>

          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              type="password"
              required
              minLength={8}
              placeholder="At least 8 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {mode === "signup" && (
            <>
              <div className="field">
                <label htmlFor="signup-name">Full name</label>
                <input
                  id="signup-name"
                  type="text"
                  required
                  placeholder="e.g. Alice Johnson"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="login-role">Role</label>
                <select
                  id="login-role"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                >
                  <option value="attendee">Attendee</option>
                  <option value="organizer">Organizer</option>
                  <option value="staff">Staff</option>
                </select>
              </div>
            </>
          )}

          <div className="form-actions">
            <button type="submit" className="primary" disabled={loading}>
              {loading ? "Loading…" : mode === "login" ? "Sign in" : "Create account"}
            </button>
          </div>
        </form>

        <p className="mode-toggle">
          {mode === "login"
            ? "Don't have an account? "
            : "Already have an account? "}
          <button
            type="button"
            onClick={() => setMode(mode === "login" ? "signup" : "login")}
            className="link"
          >
            {mode === "login" ? "Sign up" : "Sign in"}
          </button>
        </p>
      </div>
    </div>
  );
}