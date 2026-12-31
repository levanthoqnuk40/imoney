
import React from 'react';
import ReactDOM from 'react-dom/client';
import App, { SharedExpensePublicPage } from './App';
import { PublicExpense } from './components/ExpenseSharing';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
function Entry() {
  const [hash, setHash] = React.useState(location.hash);
  React.useEffect(() => {
    const update = () => setHash(location.hash);
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  const token = hash.match(/^#\/expense\/([a-f0-9-]{36})$/i)?.[1];
  if (token) return <PublicExpense key={token} token={token} />;
  const legacy = hash.match(/^#\/share\/([^?]+)/)?.[1];
  return legacy ? <SharedExpensePublicPage payload={legacy} /> : <App />;
}
root.render(<React.StrictMode><Entry /></React.StrictMode>);
