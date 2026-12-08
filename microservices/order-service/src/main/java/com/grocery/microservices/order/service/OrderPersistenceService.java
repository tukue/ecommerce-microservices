package com.grocery.microservices.order.service;

import com.grocery.microservices.order.model.Order;
import com.grocery.microservices.order.model.OrderStatus;
import com.grocery.microservices.order.repository.OrderRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;

@Service
public class OrderPersistenceService {
    private static final Logger log = LoggerFactory.getLogger(OrderPersistenceService.class);
    private final OrderRepository repository;

    public OrderPersistenceService(OrderRepository repository) {
        this.repository = repository;
    }

    @Transactional
    public Order createOrder(Order order, String correlationId) {
        if (order.getIdempotencyKey() == null || order.getIdempotencyKey().isBlank()) {
            order.setIdempotencyKey(UUID.randomUUID().toString());
        }
        order.setStatus(OrderStatus.PENDING);
        order.setOrderDate(LocalDateTime.now());
        order.setCorrelationId(correlationId == null || correlationId.isBlank()
                ? UUID.randomUUID().toString()
                : correlationId);
        Order savedOrder = repository.save(order);
        log.info("EVENT=ORDER_CREATED ORDER_ID={} USER_ID={} TOTAL={} CORRELATION_ID={}",
            savedOrder.getId(), savedOrder.getUserId(), savedOrder.getTotal(), savedOrder.getCorrelationId());
        return savedOrder;
    }

    @Transactional(readOnly = true)
    public Optional<Order> findOrderFor(String customerId, String idempotencyKey) {
        return repository.findFirstByUserIdAndIdempotencyKey(customerId, idempotencyKey);
    }
}
