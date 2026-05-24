import type React from 'react';
import { motion } from 'motion/react';

interface EmptyStateProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
}

export const EmptyState = ({ icon: Icon, title, description, action }: EmptyStateProps) => (
  <motion.div
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    className="flex flex-col items-center justify-center py-16 text-center"
  >
    <Icon className="w-12 h-12 text-ink/20 mb-4" />
    <p className="font-bold text-ink/40 mb-1">{title}</p>
    {description && <p className="text-sm text-ink/30 mb-6">{description}</p>}
    {action && (
      <button
        onClick={action.onClick}
        className="px-6 py-3 bg-primary-blue text-white rounded-2xl font-bold text-sm"
      >
        {action.label}
      </button>
    )}
  </motion.div>
);
