import { createContext, useContext, useState, useCallback, useEffect } from "react";
import { setToken, clearToken, onAuthRequired, login as apiLogin, signup as apiSignup } from "../services/api.js";

const AuthContext = createContext(null);

/**
 * Actions:
 *   login(email, password)    — POST /api/auth/login (via api.js)
 *   signup(email, password, role) — POST /api/auth/signup (via api.js)
 *   logout()                  — clear token and user
 */
export function AuthProvider({ children }) {
  const [token, setTokenState] = useState(null);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Restore session from sessionStorage on first load.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem("ticketing_session");
      if (saved) {
        const { token: savedToken, user: savedUser } = JSON.parse(saved);
        if (savedToken) {
          setTokenState(savedToken);
          setUser(savedUser);
        }
      }
    } catch {    }
  }, []);

  // Keep the api.js module's token in sync with React state.
  // This ensures every API request from api.js carries the Authorization header.
  useEffect(() => {
    setToken(token);
    if (!token) clearToken();
  }, [token]);

  useEffect(() => {
    if (token && user) {
      sessionStorage.setItem("ticketing_session", JSON.stringify({ token, user }));
    } else {
      sessionStorage.removeItem("ticketing_session");
    }
  }, [token, user]);

  useEffect(() => {
    onAuthRequired(() => {
      setTokenState(null);
      setUser(null);
      setError(null);
      window.dispatchEvent(new Event("auth:required"));
    });
  }, []);

  const login = useCallback(async (email, password) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiLogin({ email, password });
      setTokenState(data.token);
     
      setToken(data.token);
      setUser({ ...data.user, name: data.user.name || data.user.email.split("@")[0] });
      setError(null);
      return data;
    } catch (err) {
      setError(err.message || "Login failed");
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const signup = useCallback(async (email, password, role, name) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiSignup({ email, password, role });
      setTokenState(data.token);
  
      setToken(data.token);
      setUser({ ...data.user, name: name || data.user.email.split("@")[0] });
      setError(null);
      return data;
    } catch (err) {
      setError(err.message || "Signup failed");
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const logout = useCallback(() => {
    setTokenState(null);
    setUser(null);
    setError(null);
  }, []);

  const value = {
    token,
    user,
    loading,
    error,
    login,
    signup,
    logout,
    isAuthenticated: !!token,
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}