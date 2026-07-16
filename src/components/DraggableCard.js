import React from 'react';
import { T } from '../constants/theme';

export function DraggableCard({ id, children, onDragStart, onDragEnd, onDragOver, onDrop, onDragEnter, onDragLeave, isDragging, isDragOver }) {
  return (
    <div
      draggable={false}
      onDragStart={(e) => onDragStart(e, id)}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragEnter={(e) => onDragEnter(e, id)}
      onDragLeave={onDragLeave}
      onDrop={(e) => onDrop(e, id)}
      style={{
        opacity: isDragging ? 0.4 : 1,
        cursor: 'default',
        transition: 'opacity 0.2s, transform 0.15s',
        transform: isDragOver && !isDragging ? 'scale(1.02)' : 'scale(1)',
        border: isDragOver && !isDragging ? `2px dashed ${T.accent}` : '2px dashed transparent',
        borderRadius: '16px',
        padding: isDragOver && !isDragging ? '4px' : '0',
        position: 'relative',
      }}
    >
      {children}
    </div>
  );
}
