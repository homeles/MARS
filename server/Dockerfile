FROM node:24-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./

# Clean, lockfile-exact install (includes devDependencies for the build)
RUN npm ci --no-audit --no-fund

# Copy the rest of the application code
COPY . .

# Build TypeScript code
RUN npm run build

# Expose the API port
EXPOSE 4000

# Command to run the application
CMD ["npm", "start"]