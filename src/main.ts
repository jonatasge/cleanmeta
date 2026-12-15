import './styles/main.css';
import { CleanMetaApp } from './ui/app';

const appRoot = document.getElementById('app');
if (appRoot) {
  new CleanMetaApp(appRoot);
}
