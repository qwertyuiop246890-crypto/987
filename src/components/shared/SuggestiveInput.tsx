import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from '../../lib/utils';

type SuggestiveInputProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  suggestions: string[];
  className?: string;
};

// 顯示可選建議的文字輸入欄位。
export const SuggestiveInput = ({
  value,
  onChange,
  placeholder,
  suggestions,
  className
}: SuggestiveInputProps) => {
  const [showSuggestions, setShowSuggestions] = useState(false);
  const filtered = suggestions.filter(s => s.toLowerCase().includes(value.toLowerCase()) && s !== value);

  return (
    <div className="relative w-full">
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setShowSuggestions(true)}
        onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
        placeholder={placeholder}
        className={cn("w-full px-4 py-4 bg-background rounded-2xl border-none focus:ring-2 focus:ring-primary-blue", className)}
      />
      <AnimatePresence>
        {showSuggestions && filtered.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="absolute left-0 right-0 top-full mt-2 bg-card-white rounded-2xl shadow-xl z-50 overflow-y-auto max-h-60 border border-divider"
          >
            {filtered.map(s => (
              <button
                key={s}
                onClick={() => onChange(s)}
                className="w-full px-4 py-3 text-left hover:bg-background text-sm font-medium transition-colors border-b border-divider last:border-none"
              >
                {s}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
