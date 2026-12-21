import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { AuthProvider } from './auth/AuthContext';
import { disableWheelOnNumberInputs } from './lib/noWheelNumber';
import { ThemeProvider } from './theme/Theme';
import './styles/theme.css';
import './styles/global.css';
import './styles/enterprise.css';
import './styles/df.css';

disableWheelOnNumberInputs();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
