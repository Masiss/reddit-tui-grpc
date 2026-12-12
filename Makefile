.PHONY: check backend-test frontend-test proto serve run

check: backend-test frontend-test

backend-test:
	cd backend && npm run test:types && npm run lint && npm run test:unit && npm run test:grpc && npm run build

frontend-test:
	cd frontend && go vet ./... && go test ./...

proto:
	protoc -I proto --go_out=frontend/internal/pb --go_opt=paths=source_relative \
	  --go-grpc_out=frontend/internal/pb --go-grpc_opt=paths=source_relative \
	  proto/reddit/v1/reddit.proto

serve:
	cd backend && npm run serve:grpc

run:
	cd frontend && go run .
