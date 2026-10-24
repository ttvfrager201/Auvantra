import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva,type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/ui/utils';
export const buttonVariants=cva('os-button',{variants:{variant:{default:'os-button-primary',secondary:'os-button-secondary',ghost:'os-button-ghost',destructive:'os-button-danger'},size:{default:'',sm:'os-button-sm',icon:'os-button-icon'}},defaultVariants:{variant:'secondary',size:'default'}});
export function Button({className,variant,size,asChild=false,...props}:React.ComponentProps<'button'>&VariantProps<typeof buttonVariants>&{asChild?:boolean}){const Comp=asChild?Slot:'button';return <Comp className={cn(buttonVariants({variant,size,className}))} {...props}/>;}
