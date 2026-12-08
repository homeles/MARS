import React from 'react';
import { Link } from 'react-router-dom';
import { TelescopeIcon } from '@primer/octicons-react';
import { EmptyState } from '../components/ui';

const NotFound: React.FC = () => (
  <div className="card mx-auto mt-10 max-w-lg">
    <EmptyState
      icon={<TelescopeIcon size={24} />}
      title="Nothing out here"
      description="This page doesn't exist. It may have been moved, or the migration was deleted."
      action={<Link to="/" className="btn-primary">Back to migrations</Link>}
    />
  </div>
);

export default NotFound;
