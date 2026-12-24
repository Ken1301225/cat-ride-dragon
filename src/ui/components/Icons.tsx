import React from 'react';

interface IconProps {
  className?: string;
}

export const BrandIcon: React.FC<IconProps> = ({ className = 'crd-icon' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M4 17.5C5.6 12 9.5 8.6 15.6 8.2C17.8 8 19.4 9.1 20.4 10.8C18.3 10.7 17 11.6 16.5 13.1C18.2 13.5 19.7 14.8 20.4 16.6C17.5 16.9 14.9 18.2 12.7 19.8C9.6 19.5 6.6 18.8 4 17.5Z"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
    />
    <path
      d="M8.8 11.4V6.8L11.2 8.7H13.2L15.6 6.8V11.4"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const CatIcon: React.FC<IconProps> = ({ className = 'crd-icon-sm' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M3 10.5V3.5L6 6H10L13 3.5V10.5C13 12.4 10.8 13.5 8 13.5C5.2 13.5 3 12.4 3 10.5Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <circle cx="6.2" cy="9.2" r="0.9" fill="currentColor" />
    <circle cx="9.8" cy="9.2" r="0.9" fill="currentColor" />
  </svg>
);

export const DragonIcon: React.FC<IconProps> = ({ className = 'crd-icon-sm' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M2.5 11.8C3.7 7.8 6.5 5.3 10.8 5C12.3 4.9 13.4 5.7 14 6.8C12.6 6.8 11.7 7.4 11.4 8.5C12.6 8.8 13.5 9.7 14 11C12 11.2 10.2 12.1 8.7 13.2C6.5 13 4.3 12.5 2.5 11.8Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
  </svg>
);

export const RefreshIcon: React.FC<IconProps> = ({ className = 'crd-icon-sm' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3L13.5 6M13.5 2.5V6H10"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const TerminalIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M3 4.5L6.5 8L3 11.5M8 11.5H13"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const SparkleIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M8 2L9.4 6.6L14 8L9.4 9.4L8 14L6.6 9.4L2 8L6.6 6.6L8 2Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
  </svg>
);

export const FileIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M4 2.5H9.5L12.5 5.5V13.5H4V2.5Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
    <path d="M9.5 2.5V5.5H12.5" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

export const AlertIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.3" />
    <path d="M8 5V8.5M8 11H8.01" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const RadarIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="8" cy="8" r="2" fill="currentColor" />
    <path
      d="M4.8 4.8A4.5 4.5 0 0 0 4.8 11.2M11.2 4.8A4.5 4.5 0 0 1 11.2 11.2"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
);

export const CopyIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
    <path
      d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4V9A1.5 1.5 0 0 0 4 10.5H5.5"
      stroke="currentColor"
      strokeWidth="1.3"
    />
  </svg>
);

export const BranchIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="5" cy="3.5" r="1.6" stroke="currentColor" strokeWidth="1.3" />
    <circle cx="5" cy="12.5" r="1.6" stroke="currentColor" strokeWidth="1.3" />
    <circle cx="11.5" cy="6.5" r="1.6" stroke="currentColor" strokeWidth="1.3" />
    <path d="M5 5.1V10.9M5 9.5C5 7.8 6.5 6.5 9.9 6.5" stroke="currentColor" strokeWidth="1.3" />
  </svg>
);

export const SearchIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="7.2" cy="7.2" r="4.5" stroke="currentColor" strokeWidth="1.4" />
    <path d="M10.6 10.6L13.5 13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const PlusIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const CommentIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M3 3.5H13V10.5H7.2L4.2 13V10.5H3V3.5Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
  </svg>
);

export const CloseIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4 4L12 12M12 4L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const OpenFileIcon: React.FC<IconProps> = ({ className = 'crd-icon-xs' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M9 3H13V7M13 3L7.5 8.5M12 9.5V12.5H3.5V4H6.5"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
