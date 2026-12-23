import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ManagementAccess } from './ManagementAccess.tsx'
import './styles.css'

createRoot(document.getElementById('root')!).render(<StrictMode><ManagementAccess /></StrictMode>)
