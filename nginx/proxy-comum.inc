# Comum a todos os /proxy/*: HTTPS com SNI no backend, o Host do backend (padrão do nginx:
# $proxy_host) e tempos que cobrem a foto da batida subindo para o storage.
proxy_http_version 1.1;
proxy_ssl_server_name on;
proxy_set_header Connection "";
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_connect_timeout 15s;
proxy_send_timeout 90s;
proxy_read_timeout 90s;
proxy_redirect off;
