'use client';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/ui/utils';
export const Dialog=DialogPrimitive.Root;
export const DialogTrigger=DialogPrimitive.Trigger;
export const DialogTitle=DialogPrimitive.Title;
export const DialogDescription=DialogPrimitive.Description;
export function DialogContent({children,className,drawer=false,...props}:React.ComponentProps<typeof DialogPrimitive.Content>&{drawer?:boolean}){return <DialogPrimitive.Portal><DialogPrimitive.Overlay className="os-overlay"/><DialogPrimitive.Content className={cn('os-dialog',drawer&&'os-drawer',className)} {...props}>{children}<DialogPrimitive.Close className="os-dialog-close" aria-label="Close dialog"><X size={17}/></DialogPrimitive.Close></DialogPrimitive.Content></DialogPrimitive.Portal>;}
