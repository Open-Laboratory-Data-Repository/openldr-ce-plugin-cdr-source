import { createRoot } from 'react-dom/client';
import { App } from './App';

const root = document.getElementById('app');
// CopyPanel sets data-openldr-ready on <body> once its first load settles.
if (root) createRoot(root).render(<App />);
