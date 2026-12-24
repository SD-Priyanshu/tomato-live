FROM node:22-alpine AS build
WORKDIR /app
ARG VITE_ENABLE_MOCK_PAYMENTS=false
ARG VITE_API_BASE_URL=""
ENV VITE_ENABLE_MOCK_PAYMENTS=$VITE_ENABLE_MOCK_PAYMENTS
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
