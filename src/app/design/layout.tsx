'use client';
import {UIProvider} from '@/components/premium/state';
export default function DesignLayout({children}:{children:React.ReactNode}){return <UIProvider>{children}</UIProvider>;}
