'use client';
import * as DropdownPrimitive from '@radix-ui/react-dropdown-menu';
import { cn } from '@/lib/ui/utils';
export const DropdownMenu=DropdownPrimitive.Root;
export const DropdownMenuTrigger=DropdownPrimitive.Trigger;
export const DropdownMenuSeparator=()=> <DropdownPrimitive.Separator className="os-menu-separator"/>;
export const DropdownMenuLabel=({children}:{children:React.ReactNode})=><DropdownPrimitive.Label className="os-menu-label">{children}</DropdownPrimitive.Label>;
export function DropdownMenuContent({className,children,...props}:React.ComponentProps<typeof DropdownPrimitive.Content>){return <DropdownPrimitive.Portal><DropdownPrimitive.Content className={cn('os-menu',className)} sideOffset={7} collisionPadding={12} {...props}>{children}</DropdownPrimitive.Content></DropdownPrimitive.Portal>;}
export function DropdownMenuItem({className,...props}:React.ComponentProps<typeof DropdownPrimitive.Item>){return <DropdownPrimitive.Item className={cn('os-menu-item',className)} {...props}/>;}
