import { useState } from 'react';
import { BackspaceIcon, PhoneIcon } from '@heroicons/react/24/outline';
import { Heading } from '@/components/ui/Heading';

interface DialPadProps {
  onCall: (houseNumber: string) => void;
  disabled?: boolean;
}

/**
 * Componente de teclado numérico tipo citófono
 * Permite ingresar el número de casa antes de iniciar la llamada.
 * Pensado para un kiosko vertical sin scroll: ocupa el alto que le deja la
 * pantalla (el padre es una columna de altura fija) y las teclas se reparten
 * ese alto, nunca bajo 44 px.
 */
export function DialPad({ onCall, disabled = false }: DialPadProps) {
  const [input, setInput] = useState('');

  const handleNumberClick = (num: string) => {
    setInput((prev) => prev + num);
  };

  const handleDelete = () => {
    setInput((prev) => prev.slice(0, -1));
  };

  const handleCall = () => {
    if (input.trim()) {
      onCall(input.trim());
    }
  };

  const buttons = [
    { value: '1', display: '1', type: 'number' as const },
    { value: '2', display: '2', type: 'number' as const },
    { value: '3', display: '3', type: 'number' as const },
    { value: '4', display: '4', type: 'number' as const },
    { value: '5', display: '5', type: 'number' as const },
    { value: '6', display: '6', type: 'number' as const },
    { value: '7', display: '7', type: 'number' as const },
    { value: '8', display: '8', type: 'number' as const },
    { value: '9', display: '9', type: 'number' as const },
    { value: 'clear', display: 'C', type: 'action' as const },
    { value: '0', display: '0', type: 'number' as const },
    { value: 'call', display: <PhoneIcon className="w-8 h-8" />, type: 'action' as const },
  ];

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-sm flex-1 flex-col">
      {/* Header */}
      <div className="mb-1 shrink-0 text-center">
        <Heading level={2} className="text-xl/7!">
          Marcar Casa/Departamento
        </Heading>
      </div>

      {/* Display */}
      <div className="bg-white dark:bg-zinc-900 rounded-2xl shadow-xl p-1.5 mb-2 shrink-0 border border-zinc-200 dark:border-zinc-800">
        <div className="relative">
          <input
            type="text"
            value={input}
            readOnly
            placeholder="Ej: 15"
            className="w-full text-center text-3xl font-mono font-bold text-zinc-950 dark:text-white bg-zinc-50 dark:bg-zinc-800 border-2 border-zinc-200 dark:border-zinc-700 rounded-xl py-1 px-14 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400 transition-colors"
          />
          {input && (
            <button
              onClick={handleDelete}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-3 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-700 rounded-lg transition-all"
              aria-label="Borrar último carácter"
            >
              <BackspaceIcon className="w-6 h-6" />
            </button>
          )}
        </div>
      </div>

      {/* Teclado Numérico */}
      <div className="flex min-h-0 flex-1 flex-col rounded-2xl border border-zinc-200 bg-white p-1.5 shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
        <div className="grid min-h-0 flex-1 grid-cols-3 grid-rows-[repeat(4,minmax(2.75rem,1fr))] gap-1.5">
          {buttons.map((btn) => {
            const isNumber = btn.type === 'number';
            const isClear = btn.value === 'clear';
            const isCall = btn.value === 'call';
            
            const handleClick = () => {
              if (isClear) {
                handleDelete();
              } else if (isCall) {
                handleCall();
              } else {
                handleNumberClick(btn.value);
              }
            };

            // Estilos base para números
            let buttonClass = "h-full min-h-11 bg-gradient-to-br active:scale-95 border rounded-xl font-bold shadow-sm hover:shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100";
            
            if (isNumber) {
              buttonClass += " from-zinc-50 to-zinc-100 dark:from-zinc-800 dark:to-zinc-700 hover:from-zinc-100 hover:to-zinc-200 dark:hover:from-zinc-700 dark:hover:to-zinc-600 border-zinc-200 dark:border-zinc-600 text-3xl text-zinc-900 dark:text-white";
            } else if (isClear) {
              buttonClass += " from-red-50 to-red-100 dark:from-red-900/30 dark:to-red-800/30 hover:from-red-100 hover:to-red-200 dark:hover:from-red-800/40 dark:hover:to-red-700/40 border-red-200 dark:border-red-700 text-2xl text-red-700 dark:text-red-300";
            } else if (isCall) {
              buttonClass += " from-green-50 to-green-100 dark:from-green-900/30 dark:to-green-800/30 hover:from-green-100 hover:to-green-200 dark:hover:from-green-800/40 dark:hover:to-green-700/40 border-green-200 dark:border-green-700 text-green-700 dark:text-green-300";
            }

            return (
              <button
                key={btn.value}
                onClick={handleClick}
                disabled={disabled || (isCall && !input.trim())}
                className={`${buttonClass} ${isCall ? 'flex items-center justify-center' : ''}`}
                aria-label={isClear ? 'Borrar' : isCall ? 'Llamar' : `Número ${btn.value}`}
              >
                {btn.display}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
